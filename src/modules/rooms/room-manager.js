import { RequestError } from "../../shared/errors.js";
import { Session } from "../players/session.js";
import { normalizeCode, uniqueCode } from "./room-code.js";
import { Room } from "./room.js";
const RESAVE_MS = 5 * 60_000;
/** Owns every room on this server: finding, creating, cleaning up and saving them. */
export class RoomManager {
    config;
    map;
    sessions;
    store;
    log;
    rooms = new Map();
    savedAt = new Map();
    timings;
    saving = Promise.resolve();
    constructor(config, map, sessions, store, log) {
        this.config = config;
        this.map = map;
        this.sessions = sessions;
        this.store = store;
        this.log = log;
        this.timings = { graceMs: config.RECONNECT_GRACE_SECONDS * 1000, loadTimeoutMs: config.LOAD_TIMEOUT_MS, resultsMs: config.RESULTS_MS };
    }
    get count() {
        return this.rooms.size;
    }
    roomOf(session) {
        return this.rooms.get(session.roomCode) ?? null;
    }
    requireRoom(session) {
        const room = this.roomOf(session);
        if (!room)
            throw new RequestError("NOT_IN_ROOM", "You are not in a room.");
        return room;
    }
    create(session, wanted, replyTo) {
        this.requireNoRoom(session);
        const maxPlayers = wanted.maxPlayers ?? this.config.DEFAULT_MAX_PLAYERS;
        const minPlayers = wanted.minPlayers ?? Math.min(this.config.DEFAULT_MIN_PLAYERS, maxPlayers);
        if (minPlayers > maxPlayers)
            throw new RequestError("INVALID_SETTINGS", "The minimum cannot be higher than the maximum.");
        const code = uniqueCode((c) => this.rooms.has(c));
        const room = new Room(code, { maxPlayers, minPlayers }, this.map, this.timings, this.log);
        this.rooms.set(code, room);
        room.join(session, replyTo);
        this.log.info({ room: code, rooms: this.rooms.size }, "room created");
    }
    join(session, rawCode, replyTo) {
        this.requireNoRoom(session);
        const room = this.rooms.get(normalizeCode(rawCode));
        if (!room)
            throw new RequestError("ROOM_NOT_FOUND", "No room has that code.");
        room.join(session, replyTo);
    }
    requireNoRoom(session) {
        if (this.roomOf(session))
            throw new RequestError("ALREADY_IN_ROOM", "Leave your current room first.");
    }
    leave(session, replyTo) {
        const room = this.requireRoom(session);
        room.remove(session.memberId, "LEFT", replyTo);
        this.dropIfEmpty(room);
    }
    tick(now) {
        for (const room of this.rooms.values()) {
            // One broken room must never stop the others.
            try {
                room.tick(now);
            }
            catch (error) {
                this.log.error({ room: room.code, error: String(error) }, "room tick failed");
            }
        }
    }
    /** Runs once a second: forgets players who did not come back, deletes empty rooms and saves changes. */
    sweep(now) {
        for (const room of this.rooms.values()) {
            for (const session of room.overdue(now)) {
                room.remove(session.memberId, "TIMEOUT");
                this.sessions.remove(session);
            }
            this.dropIfEmpty(room);
        }
        for (const session of this.sessions.expired(now, this.timings.graceMs))
            this.sessions.remove(session);
        this.save(now);
    }
    dropIfEmpty(room) {
        if (!room.isEmpty || !this.rooms.delete(room.code))
            return;
        this.savedAt.delete(room.code);
        this.queue(() => this.store.remove(room.code));
        this.log.info({ room: room.code, rooms: this.rooms.size }, "room closed");
    }
    save(now) {
        for (const room of this.rooms.values()) {
            if (!room.dirty && now - (this.savedAt.get(room.code) ?? 0) < RESAVE_MS)
                continue;
            room.dirty = false;
            this.savedAt.set(room.code, now);
            const copy = room.store(now);
            this.queue(() => this.store.save(copy));
        }
    }
    /** Writes happen one after another, so an old copy can never overwrite a newer one. */
    queue(write) {
        this.saving = this.saving.then(write).catch((error) => this.log.warn({ error: String(error) }, "saving a room failed"));
    }
    async flush(now) {
        this.save(now);
        await this.saving;
    }
    async restore(now) {
        for (const data of await this.store.loadAll()) {
            const members = new Map();
            for (const member of data.members) {
                const session = new Session(member.tokenHash, member.nickname, member.look);
                session.disconnectedAt = now;
                session.roomCode = data.code;
                session.memberId = member.id;
                members.set(member.id, session);
            }
            const room = new Room(data.code, data.settings, this.map, this.timings, this.log);
            room.restore(data, members, now);
            if (room.isEmpty)
                continue;
            this.rooms.set(data.code, room);
            for (const session of members.values())
                this.sessions.restore(session);
        }
        if (this.rooms.size > 0)
            this.log.info({ rooms: this.rooms.size }, "rooms restored");
    }
}
//# sourceMappingURL=room-manager.js.map