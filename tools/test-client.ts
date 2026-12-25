import { WebSocket } from "ws";
import { PROTOCOL_VERSION, type ClientMessageType, type MatchSnapshot, type ServerMessages, type ServerMessageType } from "../src/networking/protocol.js";
import type { PrivateState } from "../src/shared/match-types.js";
import type { PublicRoom } from "../src/shared/room-types.js";

export interface Received {
  type: ServerMessageType;
  replyTo?: number;
  payload: never;
}

/** A small protocol client without any game. Used by the tests and the load test. */
export class TestClient {
  readonly inbox: Received[] = [];
  room: PublicRoom | null = null;
  match: MatchSnapshot | null = null;
  you = 0;
  /** What the server told this player about themselves in the running match. */
  me: PrivateState | null = null;
  /** Every message as it arrived, for checks on what may never be sent. */
  readonly transcript: string[] = [];
  keepTranscript = false;
  epoch = 0;
  token = "";
  closeCode = 0;
  bytesReceived = 0;
  onMessage: ((message: Received) => void) | null = null;
  private nextId = 1;
  private waiters: { test: (m: Received) => boolean; done: (m: Received) => void }[] = [];
  private readonly closed: Promise<void>;

  private constructor(readonly socket: WebSocket) {
    this.closed = new Promise((resolve) => {
      socket.on("close", (code) => {
        this.closeCode = code;
        resolve();
      });
    });
    socket.on("error", () => undefined);
    socket.on("message", (data) => {
      const text = data.toString();
      this.bytesReceived += text.length;
      if (this.keepTranscript) this.transcript.push(text);
      this.accept(JSON.parse(text) as Received);
    });
  }

  /** Opens a socket without saying HELLO. */
  static async open(server: number | string, path = "/ws", headers: Record<string, string> = {}): Promise<TestClient> {
    const base = typeof server === "number" ? `ws://127.0.0.1:${server}` : server;
    const socket = new WebSocket(base + path, { headers });
    const client = new TestClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return client;
  }

  static async connect(port: number | string, nickname: string, color = 0, sessionToken = ""): Promise<TestClient> {
    const client = await TestClient.open(port);
    client.send("HELLO", { nickname, look: { developer: "kernel", color, accessory: "none" }, sessionToken });
    client.token = (await client.next("WELCOME")).sessionToken;
    return client;
  }

  private accept(message: Received): void {
    const payload = message.payload as { room?: PublicRoom; you?: number | PrivateState | null; epoch?: number };
    if (payload.room) this.room = payload.room;
    if (typeof payload.you === "number") this.you = payload.you;
    else if (payload.you !== undefined) this.me = payload.you;
    if (message.type === "MATCH_STARTING") this.match = message.payload;
    if (payload.epoch !== undefined) this.epoch = payload.epoch;
    this.onMessage?.(message);
    const index = this.waiters.findIndex((w) => w.test(message));
    if (index >= 0) this.waiters.splice(index, 1)[0]?.done(message);
    else if (message.type !== "PLAYER_MOVEMENT_UPDATED" || !this.onMessage) this.inbox.push(message);
  }

  send(type: ClientMessageType, payload: object = {}): number {
    const id = this.nextId++;
    this.raw(JSON.stringify({ v: PROTOCOL_VERSION, type, id, payload }));
    return id;
  }

  raw(text: string): void {
    this.socket.send(text);
  }

  /** The next message of this type, including ones that already arrived and were not read yet. */
  async next<T extends ServerMessageType>(type: T, timeoutMs = 3000, where: (payload: ServerMessages[T]) => boolean = () => true): Promise<ServerMessages[T]> {
    const test = (m: Received): boolean => m.type === type && where(m.payload as ServerMessages[T]);
    const index = this.inbox.findIndex(test);
    if (index >= 0) return this.inbox.splice(index, 1)[0]?.payload as unknown as ServerMessages[T];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No ${type} within ${timeoutMs} ms. Unread: ${this.inbox.map((m) => m.type).join(", ")}`)), timeoutMs);
      this.waiters.push({
        test,
        done: (m) => {
          clearTimeout(timer);
          resolve(m.payload as unknown as ServerMessages[T]);
        },
      });
    });
  }

  /** Waits until the room looks as described, now or later. Older states never count. */
  async roomWhere(test: (room: PublicRoom) => boolean, timeoutMs = 3000): Promise<PublicRoom> {
    const deadline = Date.now() + timeoutMs;
    while (!this.room || !test(this.room)) {
      if (Date.now() > deadline) throw new Error(`The room never matched. It is ${JSON.stringify(this.room)}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return this.room;
  }

  async rejected(type: ClientMessageType, payload: object = {}): Promise<string> {
    this.send(type, payload);
    return (await this.next("REQUEST_REJECTED", 3000, (p) => p.request === type)).code;
  }

  async create(settings: object = {}): Promise<string> {
    this.send("CREATE_ROOM", settings);
    return (await this.next("ROOM_CREATED")).room.code;
  }

  async join(code: string): Promise<this> {
    this.send("JOIN_ROOM", { code });
    await this.next("ROOM_JOINED");
    return this;
  }

  /** Pulls the plug without a goodbye, like a lost network. */
  drop(): void {
    this.socket.terminate();
  }

  async whenClosed(): Promise<number> {
    await this.closed;
    return this.closeCode;
  }
}
