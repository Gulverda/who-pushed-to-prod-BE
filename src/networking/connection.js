import { TokenBucket } from "../utils/token-bucket.js";
import { encode } from "./protocol.js";
/** Movement is skipped above this much unsent data, and the client is dropped above the second. */
const SKIP_ABOVE = 64 * 1024;
const DROP_ABOVE = 512 * 1024;
/** One WebSocket with its limits. Which player it belongs to is decided by the HELLO handshake. */
export class Connection {
    socket;
    ip;
    openedAt;
    session = null;
    strikes = 0;
    overLimit = 0;
    silentRounds = 0;
    /** Everything: 20 movement reports a second, plus room for a burst after a network hiccup. */
    messages;
    /** Buttons and other actions. */
    actions;
    /** Room codes, so they cannot be guessed quickly. */
    joins;
    constructor(socket, ip, openedAt) {
        this.socket = socket;
        this.ip = ip;
        this.openedAt = openedAt;
        this.messages = new TokenBucket(45, 120, openedAt);
        this.actions = new TokenBucket(8, 20, openedAt);
        this.joins = new TokenBucket(0.5, 8, openedAt);
    }
    send(type, payload, replyTo = 0) {
        if (this.socket.bufferedAmount > DROP_ABOVE) {
            this.socket.terminate();
            return;
        }
        this.write(encode(type, payload, replyTo));
    }
    sendDroppable(encoded) {
        if (this.socket.bufferedAmount <= SKIP_ABOVE)
            this.write(encoded);
    }
    write(text) {
        // Errors surface as a close event, which is where they are handled.
        if (this.socket.readyState === this.socket.OPEN)
            this.socket.send(text, () => undefined);
    }
    close(code, reason) {
        this.socket.close(code, reason);
        // A dead peer never answers the close frame.
        setTimeout(() => this.socket.terminate(), 2000).unref();
    }
    ping() {
        if (this.socket.readyState === this.socket.OPEN)
            this.socket.ping();
    }
    terminate() {
        this.socket.terminate();
    }
}
//# sourceMappingURL=connection.js.map