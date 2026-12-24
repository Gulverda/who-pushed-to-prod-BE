import { z } from "zod";
import { CODE_LENGTH, ROOM_MAX_PLAYERS, ROOM_MIN_PLAYERS } from "../shared/rules.js";
/** Raise this whenever an old client could misunderstand the new messages. */
export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 2048;
/** WebSocket close codes. The client decides from these whether reconnecting makes sense. */
export const CloseCode = {
    SHUTDOWN: 1001,
    PROTOCOL_MISMATCH: 4000,
    SESSION_REPLACED: 4001,
    BAD_MESSAGES: 4002,
    RATE_LIMITED: 4003,
    HELLO_TIMEOUT: 4004,
};
const lookSchema = z.strictObject({
    developer: z.string().max(24),
    color: z.int().min(0).max(63),
    accessory: z.string().max(24),
});
const playerCount = z.int().min(ROOM_MIN_PLAYERS).max(ROOM_MAX_PLAYERS);
const coordinate = z.number().min(-10_000).max(10_000);
const empty = z.strictObject({});
/** Every message a client may send. Unknown types and unknown fields are refused. */
export const clientMessages = {
    HELLO: z.strictObject({
        nickname: z.string().max(64),
        look: lookSchema,
        sessionToken: z.string().max(64).default(""),
    }),
    PING: z.strictObject({ sentAt: z.number() }),
    CREATE_ROOM: z.strictObject({ maxPlayers: playerCount.optional(), minPlayers: playerCount.optional() }),
    JOIN_ROOM: z.strictObject({ code: z.string().max(CODE_LENGTH * 3) }),
    LEAVE_ROOM: empty,
    PLAYER_READY: empty,
    PLAYER_UNREADY: empty,
    UPDATE_APPEARANCE: z.strictObject({ look: lookSchema }),
    UPDATE_ROOM_SETTINGS: z.strictObject({ maxPlayers: playerCount, minPlayers: playerCount }),
    KICK_PLAYER: z.strictObject({ playerId: z.int().positive() }),
    START_MATCH: empty,
    MATCH_LOADED: empty,
    END_MATCH: empty,
    /** tick counts the client's physics frames. epoch is the number of the last correction it applied. */
    PLAYER_MOVEMENT: z.strictObject({
        tick: z.int().min(0),
        epoch: z.int().min(0),
        x: coordinate,
        y: coordinate,
    }),
    INTERACT_WITH_OBJECT: z.strictObject({ objectId: z.string().max(48) }),
};
const envelope = z.strictObject({
    v: z.int(),
    type: z.string().max(40),
    id: z.int().min(0).default(0),
    payload: z.unknown(),
});
export function encode(type, payload, replyTo = 0) {
    return JSON.stringify(replyTo > 0 ? { v: PROTOCOL_VERSION, type, replyTo, payload } : { v: PROTOCOL_VERSION, type, payload });
}
export function decode(text) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return { ok: false, reason: "invalid", detail: "not JSON", type: "", id: 0 };
    }
    // Checked before anything else: a client from another version may use a different envelope.
    if (typeof raw === "object" && raw !== null && "v" in raw && raw.v !== PROTOCOL_VERSION) {
        return { ok: false, reason: "version", detail: `client uses protocol ${String(raw.v)}`, type: "", id: 0 };
    }
    const outer = envelope.safeParse(raw);
    if (!outer.success)
        return { ok: false, reason: "invalid", detail: "bad envelope", type: "", id: 0 };
    const { type, id, payload } = outer.data;
    if (!Object.hasOwn(clientMessages, type)) {
        return { ok: false, reason: "invalid", detail: "unknown message type", type: "", id };
    }
    const known = type;
    const inner = clientMessages[known].safeParse(payload ?? {});
    if (!inner.success)
        return { ok: false, reason: "invalid", detail: "bad payload", type: known, id };
    return { ok: true, message: { type: known, id, payload: inner.data } };
}
//# sourceMappingURL=protocol.js.map