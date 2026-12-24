import { encode } from "../../networking/protocol.js";
import { RequestError } from "../../shared/errors.js";
import { Match } from "../matches/match.js";
import { cleanLook, freeColor, uniqueNickname } from "../players/identity.js";
import { canChange } from "./room-lifecycle.js";
/** One group of players: who is in it, who leads it and which part of a match it is in. */
export class Room {
    code;
    settings;
    map;
    timings;
    log;
    state = "WAITING_FOR_PLAYERS";
    /** True when something changed that is worth saving. */
    dirty = true;
    members = new Map();
    banned = new Set();
    match = null;
    hostId = 0;
    nextId = 1;
    revision = 0;
    /** When the current STARTING or FINISHED state ends by itself. */
    deadline = 0;
    constructor(code, settings, map, timings, log) {
        this.code = code;
        this.settings = settings;
        this.map = map;
        this.timings = timings;
        this.log = log;
    }
    // ---- reading ----
    get isEmpty() {
        return this.members.size === 0;
    }
    get sessions() {
        return [...this.members.values()].map((m) => m.session);
    }
    get connectedMembers() {
        return [...this.members.values()].filter((m) => m.session.connected);
    }
    get inLobby() {
        return this.state === "WAITING_FOR_PLAYERS" || this.state === "LOBBY";
    }
    publicPlayer(member) {
        const { nickname, look, connected } = member.session;
        return { id: member.id, nickname, look, ready: member.ready, connected };
    }
    toPublic() {
        return {
            code: this.code,
            state: this.state,
            revision: this.revision,
            hostId: this.hostId,
            settings: this.settings,
            startBlocker: this.startBlocker(),
            players: [...this.members.values()].map((m) => this.publicPlayer(m)),
        };
    }
    /** The host does not press Ready: pressing Start says the same thing. */
    startBlocker() {
        if (!this.inLobby)
            return "MATCH_RUNNING";
        const present = this.connectedMembers;
        if (present.length < this.settings.minPlayers)
            return "NOT_ENOUGH_PLAYERS";
        return present.every((m) => m.ready || m.id === this.hostId) ? "" : "PLAYERS_NOT_READY";
    }
    // ---- sending ----
    broadcast(type, payload, exceptId = 0) {
        for (const member of this.members.values())
            if (member.id !== exceptId)
                member.session.send(type, payload);
    }
    /** Every change ends here, so clients always converge on the same full state. */
    announce() {
        this.revision += 1;
        this.dirty = true;
        this.broadcast("ROOM_STATE_UPDATED", { room: this.toPublic() });
    }
    // ---- membership ----
    join(session, replyTo) {
        if (this.banned.has(session.tokenHash))
            throw new RequestError("BANNED", "The host removed you from this room.");
        if (!this.inLobby)
            throw new RequestError("MATCH_IN_PROGRESS", "That match has already started.");
        if (this.members.size >= this.settings.maxPlayers)
            throw new RequestError("ROOM_FULL", "That room is full.");
        const others = this.sessions;
        session.nickname = uniqueNickname(session.wantedNickname, others.map((s) => s.nickname));
        session.look = { ...session.look, color: freeColor(session.look.color, others.map((s) => s.look.color)) };
        const member = { id: this.nextId++, session, ready: false };
        const created = this.members.size === 0;
        this.members.set(member.id, member);
        session.roomCode = this.code;
        session.memberId = member.id;
        if (created)
            this.hostId = member.id;
        this.refreshLobbyState();
        session.send(created ? "ROOM_CREATED" : "ROOM_JOINED", { you: member.id, room: this.toPublic() }, replyTo);
        this.broadcast("PLAYER_JOINED", { player: this.publicPlayer(member) }, member.id);
        this.announce();
    }
    /** Takes a member out for good. Used for leaving, kicking and running out of time to reconnect. */
    remove(memberId, reason, replyTo = 0) {
        const member = this.members.get(memberId);
        if (!member)
            return;
        member.session.send("ROOM_LEFT", { reason }, replyTo);
        member.session.roomCode = "";
        member.session.memberId = 0;
        this.members.delete(memberId);
        this.match?.remove(memberId);
        this.dirty = true;
        if (this.isEmpty)
            return;
        this.broadcast("PLAYER_LEFT", { playerId: memberId, nickname: member.session.nickname, reason });
        this.ensureHost();
        this.refreshLobbyState();
        this.announce();
    }
    kick(byId, targetId) {
        this.requireHost(byId);
        if (!this.inLobby)
            throw new RequestError("WRONG_STATE", "Players can only be removed in the lobby.");
        const target = this.members.get(targetId);
        if (!target || targetId === byId)
            throw new RequestError("PLAYER_NOT_FOUND", "That player is not in the room.");
        this.banned.add(target.session.tokenHash);
        this.remove(targetId, "KICKED");
    }
    onDisconnected(memberId) {
        this.connectionChanged(memberId, false);
    }
    /** The same player is back on a new connection. */
    onReconnected(memberId) {
        const member = this.members.get(memberId);
        if (!member)
            return;
        member.session.send("ROOM_JOINED", { you: memberId, room: this.toPublic() });
        this.connectionChanged(memberId, true);
        if (this.match && (this.state === "STARTING" || this.state === "IN_GAME")) {
            this.match.resync(memberId);
            member.session.send("MATCH_STARTING", this.match.snapshotFor(memberId, this.state === "IN_GAME"));
        }
    }
    connectionChanged(memberId, connected) {
        const member = this.members.get(memberId);
        if (!member)
            return;
        if (!connected)
            member.ready = false;
        this.broadcast("PLAYER_CONNECTION_CHANGED", { playerId: memberId, nickname: member.session.nickname, connected }, memberId);
        this.ensureHost();
        this.refreshLobbyState();
        this.announce();
    }
    /** Ownership moves to the longest-present connected player. With nobody connected it waits. */
    ensureHost() {
        if (this.members.get(this.hostId)?.session.connected)
            return;
        const next = this.connectedMembers[0] ?? (this.members.has(this.hostId) ? undefined : [...this.members.values()][0]);
        if (!next || next.id === this.hostId)
            return;
        this.hostId = next.id;
        this.broadcast("HOST_CHANGED", { playerId: next.id, nickname: next.session.nickname });
    }
    requireHost(memberId) {
        if (memberId !== this.hostId)
            throw new RequestError("NOT_HOST", "Only the host can do that.");
    }
    // ---- lobby ----
    setReady(memberId, ready) {
        const member = this.lobbyMember(memberId);
        if (member.ready === ready)
            return;
        member.ready = ready;
        this.broadcast("PLAYER_READY_CHANGED", { playerId: memberId, ready });
        this.announce();
    }
    setLook(memberId, wanted) {
        const member = this.lobbyMember(memberId);
        const look = cleanLook(wanted);
        if (this.sessions.some((s) => s !== member.session && s.look.color === look.color)) {
            throw new RequestError("COLOR_TAKEN", "Someone already wears that colour.");
        }
        member.session.look = look;
        this.announce();
    }
    updateSettings(memberId, wanted) {
        this.requireHost(memberId);
        this.lobbyMember(memberId);
        if (wanted.minPlayers > wanted.maxPlayers)
            throw new RequestError("INVALID_SETTINGS", "The minimum cannot be higher than the maximum.");
        if (wanted.maxPlayers < this.members.size)
            throw new RequestError("INVALID_SETTINGS", "More players than that are already here.");
        this.settings = { maxPlayers: wanted.maxPlayers, minPlayers: wanted.minPlayers };
        this.refreshLobbyState();
        this.announce();
    }
    lobbyMember(memberId) {
        const member = this.members.get(memberId);
        if (!member)
            throw new RequestError("NOT_IN_ROOM", "You are not in a room.");
        if (!this.inLobby)
            throw new RequestError("WRONG_STATE", "That only works in the lobby.");
        return member;
    }
    refreshLobbyState() {
        if (this.inLobby)
            this.changeState(this.connectedMembers.length >= this.settings.minPlayers ? "LOBBY" : "WAITING_FOR_PLAYERS");
    }
    // ---- match ----
    changeState(to) {
        if (to === this.state)
            return;
        if (!canChange(this.state, to))
            throw new Error(`Room ${this.code}: ${this.state} cannot become ${to}`);
        this.log.info({ room: this.code, from: this.state, to, players: this.members.size }, "room state");
        this.state = to;
        this.dirty = true;
    }
    start(memberId, now) {
        this.requireHost(memberId);
        const blocker = this.startBlocker();
        if (blocker === "NOT_ENOUGH_PLAYERS")
            throw new RequestError(blocker, `At least ${this.settings.minPlayers} players are needed.`);
        if (blocker === "PLAYERS_NOT_READY")
            throw new RequestError(blocker, "Not everyone is ready.");
        if (blocker === "MATCH_RUNNING")
            throw new RequestError("WRONG_STATE", "The match is already running.");
        this.match = Match.create(this.map, [...this.members.values()].map((m) => ({ id: m.id, nickname: m.session.nickname })), now);
        this.deadline = now + this.timings.loadTimeoutMs;
        this.changeState("STARTING");
        this.announce();
        for (const member of this.members.values())
            member.session.send("MATCH_STARTING", this.match.snapshotFor(member.id, false));
    }
    markLoaded(memberId, now) {
        if (!this.match || (this.state !== "STARTING" && this.state !== "IN_GAME"))
            return;
        this.match.markLoaded(memberId);
        if (this.state === "IN_GAME") {
            this.members.get(memberId)?.session.send("MATCH_STARTED", { matchId: this.match.id });
        }
        else {
            this.beginWhenLoaded(now);
        }
    }
    beginWhenLoaded(now) {
        if (!this.match || this.state !== "STARTING")
            return;
        const present = this.connectedMembers;
        const waiting = present.some((m) => !this.match?.players.get(m.id)?.loaded);
        if ((waiting || present.length === 0) && now < this.deadline)
            return;
        this.match.startedAt = now;
        this.changeState("IN_GAME");
        this.announce();
        this.broadcast("MATCH_STARTED", { matchId: this.match.id });
    }
    move(memberId, report, now) {
        // Reports that were on their way when the match ended are normal, so they are not an error.
        if (this.state !== "IN_GAME" || !this.match)
            return;
        const outcome = this.match.move(memberId, report, now);
        if (outcome.kind !== "corrected")
            return;
        this.log.debug({ room: this.code, player: memberId, verdict: outcome.verdict }, "movement corrected");
        this.members.get(memberId)?.session.send("PLAYER_POSITION_CORRECTED", { x: outcome.x, y: outcome.y, epoch: outcome.epoch });
    }
    interact(memberId, objectId, replyTo, now) {
        if (this.state !== "IN_GAME" || !this.match)
            throw new RequestError("WRONG_STATE", "The match is not running.");
        const result = this.match.interact(memberId, objectId, now);
        if (result.kind === "nothing")
            return;
        this.broadcast("PLAYER_INTERACTED", { playerId: memberId, objectId }, memberId);
        if (result.kind === "panel") {
            const { use, entries } = result;
            this.members.get(memberId)?.session.send("INTERACTION_GRANTED", entries ? { objectId, use, entries } : { objectId, use }, replyTo);
        }
        else {
            this.broadcast("WORLD_OBJECT_CHANGED", { kind: result.kind, objectId: result.objectId, on: result.on });
            this.dirty = true;
        }
    }
    end(memberId, now) {
        this.requireHost(memberId);
        if (this.state !== "IN_GAME" || !this.match)
            throw new RequestError("WRONG_STATE", "The match is not running.");
        this.deadline = now + this.timings.resultsMs;
        this.changeState("FINISHED");
        this.announce();
        this.broadcast("MATCH_ENDED", { matchId: this.match.id, durationMs: now - this.match.startedAt, returnToLobbyMs: this.timings.resultsMs });
    }
    returnToLobby() {
        this.match = null;
        for (const member of this.members.values())
            member.ready = false;
        this.changeState("LOBBY");
        this.refreshLobbyState();
        this.announce();
    }
    /** Runs about 30 times a second: sends movement and lets timed states end. */
    tick(now) {
        if (this.state === "STARTING")
            this.beginWhenLoaded(now);
        if (this.state === "FINISHED" && now >= this.deadline)
            this.returnToLobby();
        const moves = this.match?.drainMoves() ?? [];
        if (moves.length === 0)
            return;
        this.dirty = true;
        for (const member of this.members.values()) {
            // Nobody needs their own movement back: they are told only when it was refused.
            const others = moves.filter((sample) => sample[0] !== member.id);
            if (others.length > 0)
                member.session.outbox?.sendDroppable(encode("PLAYER_MOVEMENT_UPDATED", { moves: others }));
        }
    }
    /** Members whose time to reconnect has run out. */
    overdue(now) {
        return this.sessions.filter((s) => !s.connected && now - s.disconnectedAt >= this.timings.graceMs);
    }
    // ---- saving ----
    store(now) {
        return {
            code: this.code,
            state: this.state,
            hostId: this.hostId,
            nextId: this.nextId,
            settings: this.settings,
            banned: [...this.banned],
            members: [...this.members.values()].map(({ id, ready, session: s }) => ({ id, ready, tokenHash: s.tokenHash, nickname: s.nickname, look: s.look })),
            match: this.match?.store(now) ?? null,
        };
    }
    /** Rebuilds a room after a server restart. Everyone counts as disconnected until they come back. */
    restore(data, sessions, now) {
        this.state = data.state;
        this.hostId = data.hostId;
        this.nextId = data.nextId;
        for (const hash of data.banned)
            this.banned.add(hash);
        for (const { id } of data.members) {
            const session = sessions.get(id);
            if (session)
                this.members.set(id, { id, session, ready: false });
        }
        this.match = data.match ? Match.restore(this.map, data.match, now) : null;
        this.deadline = now + (this.state === "FINISHED" ? this.timings.resultsMs : this.timings.loadTimeoutMs);
        if (this.inLobby)
            this.state = "WAITING_FOR_PLAYERS";
    }
}
//# sourceMappingURL=room.js.map