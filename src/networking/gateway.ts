import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { Config } from "../config/config.js";
import { cleanLook, cleanNickname } from "../modules/players/identity.js";
import type { Session, SessionRegistry } from "../modules/players/session.js";
import type { RoomManager } from "../modules/rooms/room-manager.js";
import { RequestError } from "../shared/errors.js";
import type { Logger } from "../utils/logger.js";
import { TokenBucket } from "../utils/token-bucket.js";
import { Connection } from "./connection.js";
import type { MessageRouter } from "./message-router.js";
import { CloseCode, decode, MAX_MESSAGE_BYTES, type ClientMessage, type ClientPayload } from "./protocol.js";

const HELLO_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 5000;
const MAX_SILENT_ROUNDS = 3;
const MAX_STRIKES = 10;
const MAX_OVER_LIMIT = 200;

/** Accepts WebSockets, enforces limits and ties each connection to a session. */
export class Gateway {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  private readonly connections = new Set<Connection>();
  private readonly perIp = new Map<string, number>();
  private readonly attempts = new Map<string, TokenBucket>();
  private readonly timer: NodeJS.Timeout;
  private closing = false;

  constructor(
    private readonly config: Config,
    private readonly sessions: SessionRegistry,
    private readonly rooms: RoomManager,
    private readonly router: MessageRouter,
    private readonly log: Logger,
    private readonly now: () => number,
  ) {
    this.timer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  listen(server: Server): void {
    server.on("upgrade", (request, socket, head) => this.upgrade(request, socket, head));
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    const ip = this.addressOf(request);
    const refusal = this.refusal(request, ip);
    if (refusal !== "") {
      socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => this.accept(ws, ip));
  }

  private refusal(request: IncomingMessage, ip: string): string {
    if (request.url?.split("?")[0] !== "/ws") return "404 Not Found";
    if (this.closing || this.connections.size >= this.config.MAX_CONNECTIONS) return "503 Service Unavailable";
    let bucket = this.attempts.get(ip);
    if (!bucket) this.attempts.set(ip, (bucket = new TokenBucket(5, this.config.MAX_CONNECTIONS_PER_IP * 2, this.now())));
    if (!bucket.take(this.now()) || (this.perIp.get(ip) ?? 0) >= this.config.MAX_CONNECTIONS_PER_IP) return "429 Too Many Requests";
    return "";
  }

  private addressOf(request: IncomingMessage): string {
    const named = this.config.CLIENT_IP_HEADER === "" ? undefined : request.headers[this.config.CLIENT_IP_HEADER];
    if (typeof named === "string" && named !== "") return named;
    const forwarded = request.headers["x-forwarded-for"];
    // The last entry is the one our own proxy added. Earlier ones can be invented by the client.
    if (this.config.TRUST_PROXY && typeof forwarded === "string") return forwarded.split(",").at(-1)?.trim() ?? "";
    return request.socket.remoteAddress ?? "";
  }

  private accept(ws: WebSocket, ip: string): void {
    const connection = new Connection(ws, ip, this.now());
    this.connections.add(connection);
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    const helloTimer = setTimeout(() => {
      if (!connection.session) connection.close(CloseCode.HELLO_TIMEOUT, "no HELLO");
    }, HELLO_TIMEOUT_MS);
    ws.on("message", (data, isBinary) => {
      try {
        this.receive(connection, data, isBinary);
      } catch (error) {
        this.log.error({ error: error instanceof Error ? error.stack : String(error) }, "message handling failed");
      }
    });
    ws.on("pong", () => (connection.silentRounds = 0));
    ws.on("error", (error) => this.log.debug({ error: error.message }, "socket error"));
    ws.on("close", (code) => {
      clearTimeout(helloTimer);
      this.forget(connection, code);
    });
  }

  private forget(connection: Connection, code: number): void {
    this.connections.delete(connection);
    const left = (this.perIp.get(connection.ip) ?? 1) - 1;
    if (left > 0) this.perIp.set(connection.ip, left);
    else this.perIp.delete(connection.ip);
    const { session } = connection;
    connection.session = null;
    if (!session || session.outbox !== connection) return;
    session.outbox = null;
    session.disconnectedAt = this.now();
    this.log.debug({ code, room: session.roomCode }, "player disconnected");
    this.rooms.roomOf(session)?.onDisconnected(session.memberId);
  }

  private receive(connection: Connection, data: RawData, isBinary: boolean): void {
    const now = this.now();
    connection.silentRounds = 0;
    if (!connection.messages.take(now)) {
      connection.overLimit += 1;
      if (connection.overLimit > MAX_OVER_LIMIT) this.expel(connection, CloseCode.RATE_LIMITED, "RATE_LIMITED", "Too many messages.");
      return;
    }
    const result = decode(isBinary ? "" : data.toString());
    if (!result.ok) {
      if (result.reason === "version") {
        this.expel(connection, CloseCode.PROTOCOL_MISMATCH, "PROTOCOL_MISMATCH", "This version of the game does not match the server. Please update.");
        return;
      }
      connection.strikes += 1;
      this.log.debug({ detail: result.detail, type: result.type }, "invalid message");
      if (connection.strikes >= MAX_STRIKES) this.expel(connection, CloseCode.BAD_MESSAGES, "INVALID_MESSAGE", "Too many invalid messages.");
      else connection.send("REQUEST_REJECTED", { request: result.type, code: "INVALID_MESSAGE", message: "The server did not understand that." }, result.id);
      return;
    }
    this.dispatch(connection, result.message, now);
  }

  private dispatch(connection: Connection, message: ClientMessage, now: number): void {
    try {
      if (message.type === "PING") {
        connection.send("PONG", { sentAt: message.payload.sentAt }, message.id);
        return;
      }
      if (message.type !== "PLAYER_MOVEMENT" && !connection.actions.take(now)) {
        throw new RequestError("RATE_LIMITED", "Slow down a little.");
      }
      if (message.type === "HELLO") {
        if (connection.session) throw new RequestError("INVALID_MESSAGE", "Already signed in.");
        this.hello(connection, message.payload, message.id);
        return;
      }
      if (!connection.session) throw new RequestError("INVALID_MESSAGE", "Send HELLO first.");
      if (message.type === "JOIN_ROOM" && !connection.joins.take(now)) {
        throw new RequestError("RATE_LIMITED", "Too many attempts. Wait a few seconds.");
      }
      this.router.handle(connection.session, message, now);
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      connection.send("REQUEST_REJECTED", { request: message.type, code: error.code, message: error.message }, message.id);
    }
  }

  private hello(connection: Connection, payload: ClientPayload<"HELLO">, replyTo: number): void {
    const nickname = cleanNickname(payload.nickname);
    const look = cleanLook(payload.look);
    const known = this.sessions.find(payload.sessionToken);
    const { session, token } = known ? { session: known, token: payload.sessionToken } : this.sessions.create(nickname, look);
    const room = this.rooms.roomOf(session);
    if (known && !room) {
      session.nickname = session.wantedNickname = nickname;
      session.look = look;
    }
    this.replaceOldConnection(session);
    session.outbox = connection;
    connection.session = session;
    connection.send("WELCOME", { sessionToken: token, resumed: known !== null, inRoom: room !== null, reconnectGraceMs: this.config.RECONNECT_GRACE_SECONDS * 1000 }, replyTo);
    room?.onReconnected(session.memberId);
  }

  /** The newest connection with the token wins, because the older one is usually already dead. */
  private replaceOldConnection(session: Session): void {
    const old = [...this.connections].find((c) => c.session === session);
    if (!old) return;
    old.session = null;
    this.expel(old, CloseCode.SESSION_REPLACED, "SESSION_REPLACED", "You connected from another window.");
  }

  private expel(connection: Connection, closeCode: number, code: string, message: string): void {
    connection.send("CONNECTION_ERROR", { code, message });
    connection.close(closeCode, code);
  }

  private heartbeat(): void {
    for (const connection of this.connections) {
      connection.silentRounds += 1;
      if (connection.silentRounds > MAX_SILENT_ROUNDS) connection.terminate();
      else connection.ping();
    }
    for (const ip of this.attempts.keys()) if (!this.perIp.has(ip)) this.attempts.delete(ip);
  }

  /** Tells everyone the server is stopping. Their clients keep trying to come back. */
  async shutdown(): Promise<void> {
    this.closing = true;
    clearInterval(this.timer);
    for (const connection of this.connections) {
      connection.send("SERVER_SHUTDOWN", { message: "The server is restarting." });
      connection.close(CloseCode.SHUTDOWN, "server shutdown");
    }
    const deadline = Date.now() + 1500;
    while (this.connections.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const connection of this.connections) connection.terminate();
    this.wss.close();
  }
}
