import type { WebSocket } from "ws";
import type { Outbox, Session } from "../modules/players/session.js";
import { TokenBucket } from "../utils/token-bucket.js";
import { encode, type ServerMessages, type ServerMessageType } from "./protocol.js";

/** Movement is skipped above this much unsent data, and the client is dropped above the second. */
const SKIP_ABOVE = 64 * 1024;
const DROP_ABOVE = 512 * 1024;

/** One WebSocket with its limits. Which player it belongs to is decided by the HELLO handshake. */
export class Connection implements Outbox {
  session: Session | null = null;
  strikes = 0;
  overLimit = 0;
  silentRounds = 0;
  /** Everything: 20 movement reports a second, plus room for a burst after a network hiccup. */
  readonly messages: TokenBucket;
  /** Buttons and other actions. */
  readonly actions: TokenBucket;
  /** Room codes, so they cannot be guessed quickly. */
  readonly joins: TokenBucket;

  constructor(
    private readonly socket: WebSocket,
    readonly ip: string,
    readonly openedAt: number,
  ) {
    this.messages = new TokenBucket(45, 120, openedAt);
    this.actions = new TokenBucket(8, 20, openedAt);
    this.joins = new TokenBucket(0.5, 8, openedAt);
  }

  send<T extends ServerMessageType>(type: T, payload: ServerMessages[T], replyTo = 0): void {
    if (this.socket.bufferedAmount > DROP_ABOVE) {
      this.socket.terminate();
      return;
    }
    this.write(encode(type, payload, replyTo));
  }

  sendDroppable(encoded: string): void {
    if (this.socket.bufferedAmount <= SKIP_ABOVE) this.write(encoded);
  }

  private write(text: string): void {
    // Errors surface as a close event, which is where they are handled.
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(text, () => undefined);
  }

  close(code: number, reason: string): void {
    this.socket.close(code, reason);
    // A dead peer never answers the close frame.
    setTimeout(() => this.socket.terminate(), 2000).unref();
  }

  ping(): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.ping();
  }

  terminate(): void {
    this.socket.terminate();
  }
}
