import { withChanges } from "../../shared/match-settings.js";
import { encode, type ClientPayload, type ServerMessages, type ServerMessageType } from "../../networking/protocol.js";
import { RequestError } from "../../shared/errors.js";
import type { LeaveReason, PublicPlayer, PublicRoom, RoomSettings, RoomState, StartBlocker } from "../../shared/room-types.js";
import type { Logger } from "../../utils/logger.js";
import type { GameData } from "../matches/game-data.js";
import { MatchActions } from "../matches/match-actions.js";
import { MatchFlow, type PhaseTimings, type StoredFlow } from "../matches/match-flow.js";
import type { MatchHost } from "../matches/match-host.js";
import { Match, type StoredMatch } from "../matches/match.js";
import { cleanLook, freeColor, uniqueNickname } from "../players/identity.js";
import type { Session } from "../players/session.js";
import { canChange, isPlaying } from "./room-lifecycle.js";

interface Member {
  id: number;
  session: Session;
  ready: boolean;
}

export interface RoomTimings extends PhaseTimings {
  graceMs: number;
  loadTimeoutMs: number;
}

/** One match with the parts that drive it. Always created and dropped together. */
export interface RunningMatch {
  match: Match;
  flow: MatchFlow;
  actions: MatchActions;
}

export interface StoredRoom {
  code: string;
  state: RoomState;
  hostId: number;
  nextId: number;
  settings: RoomSettings;
  banned: string[];
  members: { id: number; tokenHash: string; nickname: string; look: PublicPlayer["look"]; ready: boolean }[];
  match: { state: StoredMatch; flow: StoredFlow } | null;
}

/** One group of players: who is in it, who leads it and which part of a match it is in. */
export class Room {
  state: RoomState = "WAITING_FOR_PLAYERS";
  /** True when something changed that is worth saving. */
  dirty = true;
  private readonly members = new Map<number, Member>();
  private readonly banned = new Set<string>();
  /** Null in the lobby. */
  running: RunningMatch | null = null;
  private hostId = 0;
  private nextId = 1;
  private revision = 0;
  /** When STARTING stops waiting for slow clients. */
  private loadDeadline = 0;
  private readonly host: MatchHost;

  constructor(
    readonly code: string,
    private settings: RoomSettings,
    private readonly data: GameData,
    private readonly lowestMinPlayers: number,
    private readonly timings: RoomTimings,
    private readonly log: Logger,
  ) {
    const room = this;
    this.host = {
      get state() {
        return room.state;
      },
      enter: (state) => {
        this.changeState(state);
        this.announce();
      },
      send: (id, type, payload, replyTo) => this.members.get(id)?.session.send(type, payload, replyTo),
      broadcast: (type, payload, exceptId) => this.broadcast(type, payload, exceptId),
      isConnected: (id) => this.members.get(id)?.session.connected === true,
    };
  }

  // ---- reading ----

  get isEmpty(): boolean {
    return this.members.size === 0;
  }

  get sessions(): Session[] {
    return [...this.members.values()].map((m) => m.session);
  }

  private get connectedMembers(): Member[] {
    return [...this.members.values()].filter((m) => m.session.connected);
  }

  private get inLobby(): boolean {
    return this.state === "WAITING_FOR_PLAYERS" || this.state === "LOBBY";
  }

  private publicPlayer(member: Member): PublicPlayer {
    const { nickname, look, connected } = member.session;
    return { id: member.id, nickname, look, ready: member.ready, connected };
  }

  toPublic(): PublicRoom {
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
  private startBlocker(): StartBlocker {
    if (!this.inLobby) return "MATCH_RUNNING";
    const present = this.connectedMembers;
    if (present.length < this.settings.minPlayers) return "NOT_ENOUGH_PLAYERS";
    return present.every((m) => m.ready || m.id === this.hostId) ? "" : "PLAYERS_NOT_READY";
  }

  // ---- sending ----

  private broadcast<T extends ServerMessageType>(type: T, payload: ServerMessages[T], exceptId = 0): void {
    for (const member of this.members.values()) if (member.id !== exceptId) member.session.send(type, payload);
  }

  /** Every change ends here, so clients always converge on the same full state. */
  private announce(): void {
    this.revision += 1;
    this.dirty = true;
    this.broadcast("ROOM_STATE_UPDATED", { room: this.toPublic() });
  }

  // ---- membership ----

  join(session: Session, replyTo: number): void {
    if (this.banned.has(session.tokenHash)) throw new RequestError("BANNED", "The host removed you from this room.");
    if (!this.inLobby) throw new RequestError("MATCH_IN_PROGRESS", "That match has already started.");
    if (this.members.size >= this.settings.maxPlayers) throw new RequestError("ROOM_FULL", "That room is full.");
    const others = this.sessions;
    session.nickname = uniqueNickname(session.wantedNickname, others.map((s) => s.nickname));
    session.look = { ...session.look, color: freeColor(session.look.color, others.map((s) => s.look.color)) };
    const member: Member = { id: this.nextId++, session, ready: false };
    const created = this.members.size === 0;
    this.members.set(member.id, member);
    session.roomCode = this.code;
    session.memberId = member.id;
    if (created) this.hostId = member.id;
    this.refreshLobbyState();
    session.send(created ? "ROOM_CREATED" : "ROOM_JOINED", { you: member.id, room: this.toPublic() }, replyTo);
    this.broadcast("PLAYER_JOINED", { player: this.publicPlayer(member) }, member.id);
    this.announce();
  }

  /** Takes a member out for good. Used for leaving, kicking and running out of time to reconnect. */
  remove(memberId: number, reason: LeaveReason, replyTo = 0): void {
    const member = this.members.get(memberId);
    if (!member) return;
    member.session.send("ROOM_LEFT", { reason }, replyTo);
    member.session.roomCode = "";
    member.session.memberId = 0;
    this.members.delete(memberId);
    this.dirty = true;
    if (this.isEmpty) return;
    this.broadcast("PLAYER_LEFT", { playerId: memberId, nickname: member.session.nickname, reason });
    this.ensureHost();
    this.refreshLobbyState();
    this.announce();
    this.running?.flow.playerLeft(memberId);
  }

  kick(byId: number, targetId: number): void {
    this.requireHost(byId);
    if (!this.inLobby) throw new RequestError("WRONG_STATE", "Players can only be removed in the lobby.");
    const target = this.members.get(targetId);
    if (!target || targetId === byId) throw new RequestError("PLAYER_NOT_FOUND", "That player is not in the room.");
    this.banned.add(target.session.tokenHash);
    this.remove(targetId, "KICKED");
  }

  onDisconnected(memberId: number): void {
    this.connectionChanged(memberId, false);
  }

  /** The same player is back on a new connection. */
  onReconnected(memberId: number): void {
    const member = this.members.get(memberId);
    if (!member) return;
    member.session.send("ROOM_JOINED", { you: memberId, room: this.toPublic() });
    this.connectionChanged(memberId, true);
    if (!this.running) return;
    const { match, flow } = this.running;
    match.resync(memberId);
    member.session.send("MATCH_STARTING", flow.snapshotFor(memberId));
    const result = flow.result();
    if (result) member.session.send("MATCH_ENDED", result);
  }

  private connectionChanged(memberId: number, connected: boolean): void {
    const member = this.members.get(memberId);
    if (!member) return;
    if (!connected) member.ready = false;
    this.broadcast("PLAYER_CONNECTION_CHANGED", { playerId: memberId, nickname: member.session.nickname, connected }, memberId);
    this.ensureHost();
    this.refreshLobbyState();
    this.announce();
  }

  /** Ownership moves to the longest-present connected player. With nobody connected it waits. */
  private ensureHost(): void {
    if (this.members.get(this.hostId)?.session.connected) return;
    const next = this.connectedMembers[0] ?? (this.members.has(this.hostId) ? undefined : [...this.members.values()][0]);
    if (!next || next.id === this.hostId) return;
    this.hostId = next.id;
    this.broadcast("HOST_CHANGED", { playerId: next.id, nickname: next.session.nickname });
  }

  private requireHost(memberId: number): void {
    if (memberId !== this.hostId) throw new RequestError("NOT_HOST", "Only the host can do that.");
  }

  // ---- lobby ----

  setReady(memberId: number, ready: boolean): void {
    const member = this.lobbyMember(memberId);
    if (member.ready === ready) return;
    member.ready = ready;
    this.broadcast("PLAYER_READY_CHANGED", { playerId: memberId, ready });
    this.announce();
  }

  setLook(memberId: number, wanted: PublicPlayer["look"]): void {
    const member = this.lobbyMember(memberId);
    const look = cleanLook(wanted);
    if (this.sessions.some((s) => s !== member.session && s.look.color === look.color)) {
      throw new RequestError("COLOR_TAKEN", "Someone already wears that colour.");
    }
    member.session.look = look;
    this.announce();
  }

  updateSettings(memberId: number, wanted: ClientPayload<"UPDATE_ROOM_SETTINGS">): void {
    this.requireHost(memberId);
    this.lobbyMember(memberId);
    const settings = withChanges(this.settings, wanted);
    checkPlayerLimits(settings, this.lowestMinPlayers);
    if (settings.maxPlayers < this.members.size) throw new RequestError("INVALID_SETTINGS", "More players than that are already here.");
    this.settings = settings;
    this.refreshLobbyState();
    this.announce();
  }

  private lobbyMember(memberId: number): Member {
    const member = this.members.get(memberId);
    if (!member) throw new RequestError("NOT_IN_ROOM", "You are not in a room.");
    if (!this.inLobby) throw new RequestError("WRONG_STATE", "That only works in the lobby.");
    return member;
  }

  private refreshLobbyState(): void {
    if (this.inLobby) this.changeState(this.connectedMembers.length >= this.settings.minPlayers ? "LOBBY" : "WAITING_FOR_PLAYERS");
  }

  // ---- match ----

  private changeState(to: RoomState): void {
    if (to === this.state) return;
    if (!canChange(this.state, to)) throw new Error(`Room ${this.code}: ${this.state} cannot become ${to}`);
    this.log.info({ room: this.code, from: this.state, to, players: this.members.size }, "room state");
    this.state = to;
    this.dirty = true;
  }

  start(memberId: number, now: number): void {
    this.requireHost(memberId);
    const blocker = this.startBlocker();
    if (blocker === "NOT_ENOUGH_PLAYERS") throw new RequestError(blocker, `At least ${this.settings.minPlayers} players are needed.`);
    if (blocker === "PLAYERS_NOT_READY") throw new RequestError(blocker, "Not everyone is ready.");
    if (blocker === "MATCH_RUNNING") throw new RequestError("WRONG_STATE", "The match is already running.");
    const { maxPlayers: _max, minPlayers: _min, ...rules } = this.settings;
    const members = [...this.members.values()].map((m) => ({ id: m.id, nickname: m.session.nickname, look: m.session.look }));
    const { flow } = this.run(Match.create(this.data, rules, members, now));
    this.loadDeadline = now + this.timings.loadTimeoutMs;
    this.changeState("STARTING");
    this.announce();
    for (const member of this.members.values()) member.session.send("MATCH_STARTING", flow.snapshotFor(member.id));
  }

  private run(match: Match): RunningMatch {
    const flow = new MatchFlow(match, this.host, this.timings);
    this.running = { match, flow, actions: new MatchActions(match, flow, this.host) };
    return this.running;
  }

  markLoaded(memberId: number, now: number): void {
    if (!this.running) return;
    const { match } = this.running;
    match.markLoaded(memberId);
    if (this.state === "STARTING") this.beginWhenLoaded(now);
    else if (this.state === "IN_GAME") this.members.get(memberId)?.session.send("MATCH_STARTED", { matchId: match.id });
  }

  private beginWhenLoaded(now: number): void {
    if (!this.running || this.state !== "STARTING") return;
    if (this.members.size < this.settings.minPlayers) return this.returnToLobby();
    const { match, flow } = this.running;
    const present = this.connectedMembers;
    const waiting = present.some((m) => !match.players.get(m.id)?.loaded);
    if ((waiting || present.length === 0) && now < this.loadDeadline) return;
    flow.begin();
  }

  move(memberId: number, report: ClientPayload<"PLAYER_MOVEMENT">, now: number): void {
    // Reports that were on their way when a meeting began are normal, so they are not an error.
    if (this.state !== "IN_GAME" || !this.running) return;
    const outcome = this.running.match.move(memberId, report, now);
    if (outcome.kind !== "corrected") return;
    this.log.debug({ room: this.code, player: memberId, verdict: outcome.verdict }, "movement corrected");
    this.members.get(memberId)?.session.send("PLAYER_POSITION_CORRECTED", { x: outcome.x, y: outcome.y, epoch: outcome.epoch });
  }

  /** For requests that only make sense in a match. Whatever they change is worth saving. */
  requireMatch(): RunningMatch {
    if (!this.running || !isPlaying(this.state)) throw new RequestError("WRONG_STATE", "The match is not running.");
    this.dirty = true;
    return this.running;
  }

  end(memberId: number): void {
    this.requireHost(memberId);
    this.requireMatch().flow.end({ winner: "nobody", reason: "HOST_ENDED" });
  }

  /** The host does not want to wait until the results close by themselves. */
  skipResults(memberId: number): void {
    this.requireHost(memberId);
    if (this.state !== "GAME_OVER") throw new RequestError("WRONG_STATE", "The match is not over yet.");
    this.returnToLobby();
  }

  private returnToLobby(): void {
    this.running = null;
    for (const member of this.members.values()) member.ready = false;
    this.changeState("LOBBY");
    this.refreshLobbyState();
    this.announce();
  }

  /** Runs about 30 times a second: sends movement and lets timed phases end. */
  tick(now: number): void {
    if (!this.running) return;
    this.beginWhenLoaded(now);
    const { match, flow } = this.running;
    flow.tick(now);
    if (flow.isOver) return this.returnToLobby();
    // Timers run all the time, so a running match is saved with every sweep.
    if (isPlaying(this.state)) this.dirty = true;
    const moves = match.drainMoves();
    if (moves.length === 0) return;
    for (const member of this.members.values()) {
      // Nobody needs their own movement back: they are told only when it was refused.
      const others = moves.filter((sample) => sample[0] !== member.id);
      if (others.length > 0) member.session.outbox?.sendDroppable(encode("PLAYER_MOVEMENT_UPDATED", { moves: others }));
    }
  }

  /** Members whose time to reconnect has run out. */
  overdue(now: number): Session[] {
    return this.sessions.filter((s) => !s.connected && now - s.disconnectedAt >= this.timings.graceMs);
  }

  // ---- saving ----

  store(): StoredRoom {
    return {
      code: this.code,
      state: this.state,
      hostId: this.hostId,
      nextId: this.nextId,
      settings: this.settings,
      banned: [...this.banned],
      members: [...this.members.values()].map(({ id, ready, session: s }) => ({ id, ready, tokenHash: s.tokenHash, nickname: s.nickname, look: s.look })),
      match: this.running && { state: this.running.match.store(), flow: this.running.flow.store() },
    };
  }

  /** Rebuilds a room after a server restart. Everyone counts as disconnected until they come back. */
  restore(data: StoredRoom, sessions: Map<number, Session>, now: number): void {
    this.state = data.state;
    this.hostId = data.hostId;
    this.nextId = data.nextId;
    for (const hash of data.banned) this.banned.add(hash);
    for (const { id } of data.members) {
      const session = sessions.get(id);
      if (session) this.members.set(id, { id, session, ready: false });
    }
    if (data.match) this.run(Match.restore(this.data, data.match.state, now)).flow.restore(data.match.flow);
    this.loadDeadline = now + this.timings.loadTimeoutMs;
    if (this.inLobby) this.state = "WAITING_FOR_PLAYERS";
  }
}

export function checkPlayerLimits({ minPlayers, maxPlayers }: RoomSettings, lowest: number): void {
  if (minPlayers > maxPlayers) throw new RequestError("INVALID_SETTINGS", "The minimum cannot be higher than the maximum.");
  if (minPlayers < lowest) throw new RequestError("INVALID_SETTINGS", `A match needs at least ${lowest} players.`);
}
