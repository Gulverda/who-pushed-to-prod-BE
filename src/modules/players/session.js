import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
/** One player's identity on the server. It outlives a lost connection until the grace period ends. */
export class Session {
    tokenHash;
    nickname;
    look;
    outbox = null;
    disconnectedAt = 0;
    roomCode = "";
    /** Id inside the current room. 0 when not in a room. */
    memberId = 0;
    /** What the player asked for. nickname can differ when that name was taken in the room. */
    wantedNickname;
    constructor(tokenHash, nickname, look) {
        this.tokenHash = tokenHash;
        this.nickname = nickname;
        this.look = look;
        this.wantedNickname = nickname;
    }
    get connected() {
        return this.outbox !== null;
    }
    send(type, payload, replyTo = 0) {
        this.outbox?.send(type, payload, replyTo);
    }
}
export function hashToken(token) {
    return createHash("sha256").update(token).digest("hex");
}
/** Finds sessions by secret token. Only hashes are kept, so a leaked store cannot be used to log in. */
export class SessionRegistry {
    byHash = new Map();
    get size() {
        return this.byHash.size;
    }
    create(nickname, look) {
        const token = randomBytes(32).toString("base64url");
        const session = new Session(hashToken(token), nickname, look);
        this.byHash.set(session.tokenHash, session);
        return { session, token };
    }
    restore(session) {
        this.byHash.set(session.tokenHash, session);
    }
    find(token) {
        if (token === "")
            return null;
        const hash = hashToken(token);
        const session = this.byHash.get(hash);
        if (!session)
            return null;
        return timingSafeEqual(Buffer.from(session.tokenHash), Buffer.from(hash)) ? session : null;
    }
    remove(session) {
        this.byHash.delete(session.tokenHash);
    }
    /** Sessions that are not in a room and whose owner did not come back in time. */
    expired(now, graceMs) {
        return [...this.byHash.values()].filter((s) => !s.connected && s.roomCode === "" && now - s.disconnectedAt >= graceMs);
    }
}
//# sourceMappingURL=session.js.map