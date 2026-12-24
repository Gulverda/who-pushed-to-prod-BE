import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ServerMessages, ServerMessageType } from "../../networking/protocol.js";
import type { Look } from "../../shared/room-types.js";

/** The session's way to reach its player. Implemented by networking, so rules never touch sockets. */
export interface Outbox {
  send<T extends ServerMessageType>(type: T, payload: ServerMessages[T], replyTo?: number): void;
  /** Movement may be skipped for a client that cannot keep up. */
  sendDroppable(encoded: string): void;
  close(code: number, reason: string): void;
}

/** One player's identity on the server. It outlives a lost connection until the grace period ends. */
export class Session {
  outbox: Outbox | null = null;
  disconnectedAt = 0;
  roomCode = "";
  /** Id inside the current room. 0 when not in a room. */
  memberId = 0;

  /** What the player asked for. nickname can differ when that name was taken in the room. */
  wantedNickname: string;

  constructor(
    readonly tokenHash: string,
    public nickname: string,
    public look: Look,
  ) {
    this.wantedNickname = nickname;
  }

  get connected(): boolean {
    return this.outbox !== null;
  }

  send<T extends ServerMessageType>(type: T, payload: ServerMessages[T], replyTo = 0): void {
    this.outbox?.send(type, payload, replyTo);
  }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Finds sessions by secret token. Only hashes are kept, so a leaked store cannot be used to log in. */
export class SessionRegistry {
  private readonly byHash = new Map<string, Session>();

  get size(): number {
    return this.byHash.size;
  }

  create(nickname: string, look: Look): { session: Session; token: string } {
    const token = randomBytes(32).toString("base64url");
    const session = new Session(hashToken(token), nickname, look);
    this.byHash.set(session.tokenHash, session);
    return { session, token };
  }

  restore(session: Session): void {
    this.byHash.set(session.tokenHash, session);
  }

  find(token: string): Session | null {
    if (token === "") return null;
    const hash = hashToken(token);
    const session = this.byHash.get(hash);
    if (!session) return null;
    return timingSafeEqual(Buffer.from(session.tokenHash), Buffer.from(hash)) ? session : null;
  }

  remove(session: Session): void {
    this.byHash.delete(session.tokenHash);
  }

  /** Sessions that are not in a room and whose owner did not come back in time. */
  expired(now: number, graceMs: number): Session[] {
    return [...this.byHash.values()].filter((s) => !s.connected && s.roomCode === "" && now - s.disconnectedAt >= graceMs);
  }
}
