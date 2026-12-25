import type { Config } from "../../config/config.js";
import { RequestError } from "../../shared/errors.js";
import type { Logger } from "../../utils/logger.js";
import { DEFAULT_MATCH_SETTINGS, withChanges } from "../../shared/match-settings.js";
import type { ClientPayload } from "../../networking/protocol.js";
import type { GameData } from "../matches/game-data.js";
import { Session, type SessionRegistry } from "../players/session.js";
import type { RoomStore } from "../storage/room-store.js";
import { normalizeCode, uniqueCode } from "./room-code.js";
import { checkPlayerLimits, Room, type RoomTimings } from "./room.js";

const RESAVE_MS = 5 * 60_000;

/** Owns every room on this server: finding, creating, cleaning up and saving them. */
export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly savedAt = new Map<string, number>();
  private readonly timings: RoomTimings;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: Config,
    private readonly data: GameData,
    private readonly sessions: SessionRegistry,
    private readonly store: RoomStore,
    private readonly log: Logger,
  ) {
    this.timings = { graceMs: config.RECONNECT_GRACE_SECONDS * 1000, loadTimeoutMs: config.LOAD_TIMEOUT_MS, revealMs: config.ROLE_REVEAL_MS, voteResultMs: config.VOTE_RESULT_MS, resultsMs: config.RESULTS_MS };
  }

  get count(): number {
    return this.rooms.size;
  }

  roomOf(session: Session): Room | null {
    return this.rooms.get(session.roomCode) ?? null;
  }

  /** Only tests look rooms up by code. */
  find(code: string): Room | null {
    return this.rooms.get(code) ?? null;
  }

  requireRoom(session: Session): Room {
    const room = this.roomOf(session);
    if (!room) throw new RequestError("NOT_IN_ROOM", "You are not in a room.");
    return room;
  }

  create(session: Session, wanted: ClientPayload<"CREATE_ROOM">, replyTo: number): void {
    this.requireNoRoom(session);
    const { DEFAULT_MAX_PLAYERS: maxPlayers, DEFAULT_MIN_PLAYERS: minPlayers, LOWEST_MIN_PLAYERS: lowest } = this.config;
    const settings = withChanges({ ...DEFAULT_MATCH_SETTINGS, maxPlayers, minPlayers }, wanted);
    checkPlayerLimits(settings, lowest);
    const code = uniqueCode((c) => this.rooms.has(c));
    const room = new Room(code, settings, this.data, lowest, this.timings, this.log);
    this.rooms.set(code, room);
    room.join(session, replyTo);
    this.log.info({ room: code, rooms: this.rooms.size }, "room created");
  }

  join(session: Session, rawCode: string, replyTo: number): void {
    this.requireNoRoom(session);
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) throw new RequestError("ROOM_NOT_FOUND", "No room has that code.");
    room.join(session, replyTo);
  }

  private requireNoRoom(session: Session): void {
    if (this.roomOf(session)) throw new RequestError("ALREADY_IN_ROOM", "Leave your current room first.");
  }

  leave(session: Session, replyTo: number): void {
    const room = this.requireRoom(session);
    room.remove(session.memberId, "LEFT", replyTo);
    this.dropIfEmpty(room);
  }

  tick(now: number): void {
    for (const room of this.rooms.values()) {
      // One broken room must never stop the others.
      try {
        room.tick(now);
      } catch (error) {
        this.log.error({ room: room.code, error: String(error) }, "room tick failed");
      }
    }
  }

  /** Runs once a second: forgets players who did not come back, deletes empty rooms and saves changes. */
  sweep(now: number): void {
    for (const room of this.rooms.values()) {
      for (const session of room.overdue(now)) {
        room.remove(session.memberId, "TIMEOUT");
        this.sessions.remove(session);
      }
      this.dropIfEmpty(room);
    }
    for (const session of this.sessions.expired(now, this.timings.graceMs)) this.sessions.remove(session);
    this.save(now);
  }

  private dropIfEmpty(room: Room): void {
    if (!room.isEmpty || !this.rooms.delete(room.code)) return;
    this.savedAt.delete(room.code);
    this.queue(() => this.store.remove(room.code));
    this.log.info({ room: room.code, rooms: this.rooms.size }, "room closed");
  }

  private save(now: number): void {
    for (const room of this.rooms.values()) {
      if (!room.dirty && now - (this.savedAt.get(room.code) ?? 0) < RESAVE_MS) continue;
      room.dirty = false;
      this.savedAt.set(room.code, now);
      const copy = room.store();
      this.queue(() => this.store.save(copy));
    }
  }

  /** Writes happen one after another, so an old copy can never overwrite a newer one. */
  private queue(write: () => Promise<void>): void {
    this.saving = this.saving.then(write).catch((error: unknown) => this.log.warn({ error: String(error) }, "saving a room failed"));
  }

  async flush(now: number): Promise<void> {
    this.save(now);
    await this.saving;
  }

  async restore(now: number): Promise<void> {
    for (const data of await this.store.loadAll()) {
      const members = new Map<number, Session>();
      for (const member of data.members) {
        const session = new Session(member.tokenHash, member.nickname, member.look);
        session.disconnectedAt = now;
        session.roomCode = data.code;
        session.memberId = member.id;
        members.set(member.id, session);
      }
      const room = new Room(data.code, data.settings, this.data, this.config.LOWEST_MIN_PLAYERS, this.timings, this.log);
      room.restore(data, members, now);
      if (room.isEmpty) continue;
      this.rooms.set(data.code, room);
      for (const session of members.values()) this.sessions.restore(session);
    }
    if (this.rooms.size > 0) this.log.info({ rooms: this.rooms.size }, "rooms restored");
  }
}
