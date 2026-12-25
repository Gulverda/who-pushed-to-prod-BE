import { randomUUID } from "node:crypto";
import type { MatchPlayerState, MatchSnapshot, MoveSample } from "../../networking/protocol.js";
import type { EvidenceEntry, HackerState, MatchStats, PrivateState, PublicBody, Role } from "../../shared/match-types.js";
import { ABILITIES } from "../../shared/match-types.js";
import { hackerCount, KILL_RANGES, type MatchSettings } from "../../shared/match-settings.js";
import type { Look, RoomState } from "../../shared/room-types.js";
import { secureRandom } from "../../utils/random.js";
import { EvidenceLog, type EvidenceRecord, type StoredEvidence } from "./evidence-log.js";
import type { GameData } from "./game-data.js";
import { applyMove, newMover, type Mover, type MoveVerdict } from "./movement-validator.js";
import { contains, type Point } from "./office-map.js";
import { dealRoles } from "./roles.js";
import { SabotageBoard, type StoredSabotage } from "./sabotage-board.js";
import { TaskBoard, type StoredTasks } from "./task-board.js";
import { WorldState, type StoredWorld } from "./world-state.js";

export interface MatchPlayer extends Mover {
  readonly id: number;
  readonly nickname: string;
  readonly look: Look;
  /** Null until the match has loaded for everyone. Never put this into anything public. */
  role: Role | null;
  /** Goes up with every correction. Reports made before the client saw it are ignored. */
  epoch: number;
  loaded: boolean;
  /** Left for good. They stay in the record, because the results list everybody. */
  left: boolean;
  regionId: string;
  corrections: number;
  killReadyAt: number;
  meetingsLeft: number;
  /** The task window that is open, or null. */
  openTask: { taskId: string; objectId: string } | null;
  /** Wrong answers cost a moment, so solutions cannot be tried out by a script. */
  answerReadyAt: number;
  watchingCameras: boolean;
  /** Bodies this player has been told about. */
  seenBodies: number[];
  /** Unfinished tasks were given to somebody else. */
  handedOver: boolean;
  cover: HackerState["cover"];
  tasksDone: number;
  repairs: number;
  eliminations: number;
}

export interface Body extends PublicBody {
  /** Match time. */
  at: number;
}

type StoredPlayer = Pick<MatchPlayer, "id" | "nickname" | "look" | "role" | "x" | "y" | "alive" | "left" | "killReadyAt" | "meetingsLeft" | "seenBodies" | "handedOver" | "cover" | "tasksDone" | "repairs" | "eliminations">;

export interface StoredMatch {
  id: string;
  settings: MatchSettings;
  clock: number;
  durationMs: number;
  buttonReadyAt: number;
  players: StoredPlayer[];
  bodies: Body[];
  nextBody: number;
  stats: MatchStats;
  world: StoredWorld;
  tasks: StoredTasks;
  sabotage: StoredSabotage;
  evidence: StoredEvidence;
}

export type MoveOutcome = { kind: "accepted" | "ignored" } | { kind: "corrected"; x: number; y: number; epoch: number; verdict: MoveVerdict };

/** What a player's screen can show around them, with a margin for the moving camera. */
const VIEW = { w: 1720, h: 880 };
/** The first elimination and the first sabotage are never possible right away. */
const OPENING_WAIT_MS = 15_000;
const BUTTON_WAIT_MS = 15_000;

/** The authoritative state of one running match. Knows nothing about rooms, sockets or hosts. */
export class Match {
  readonly players = new Map<number, MatchPlayer>();
  readonly world: WorldState;
  readonly tasks: TaskBoard;
  readonly sabotage: SabotageBoard;
  readonly evidence: EvidenceLog;
  /** Milliseconds of actual play. Stands still in meetings, so cooldowns and repairs do as well. */
  clock = 0;
  /** Milliseconds since the roles were dealt, meetings included. */
  durationMs = 0;
  /** When the emergency button works again, in match time. */
  buttonReadyAt = BUTTON_WAIT_MS;
  bodies: Body[] = [];
  stats: MatchStats = { eliminations: 0, votedOut: 0, meetings: 0, sabotages: 0, repairs: 0 };
  private nextBody = 1;
  private pending: MoveSample[] = [];

  constructor(
    readonly data: GameData,
    readonly settings: MatchSettings,
    readonly id: string = randomUUID(),
  ) {
    this.world = new WorldState(data.map);
    this.tasks = new TaskBoard(data, settings.taskGoalPercent, secureRandom);
    this.sabotage = new SabotageBoard(data, { cooldownMs: settings.sabotageCooldown * 1000, criticalWins: settings.criticalSabotage });
    this.evidence = new EvidenceLog((id) => this.players.get(id)?.nickname ?? "somebody");
  }

  static create(data: GameData, settings: MatchSettings, members: { id: number; nickname: string; look: Look }[], now: number): Match {
    const match = new Match(data, { ...settings });
    members.forEach((member, index) => match.add(member, match.seat(index), now));
    return match;
  }

  static restore(data: GameData, stored: StoredMatch, now: number): Match {
    const match = new Match(data, stored.settings, stored.id);
    const { clock, durationMs, buttonReadyAt, bodies, nextBody, stats } = structuredClone(stored);
    Object.assign(match, { clock, durationMs, buttonReadyAt, bodies, nextBody, stats });
    match.world.restore(stored.world);
    match.tasks.restore(stored.tasks);
    match.sabotage.restore(stored.sabotage);
    match.evidence.restore(stored.evidence);
    for (const { x, y, ...rest } of structuredClone(stored.players)) Object.assign(match.add(rest, { x, y }, now), rest);
    return match;
  }

  store(): StoredMatch {
    const { id, settings, clock, durationMs, buttonReadyAt, bodies, nextBody, stats } = this;
    const players = [...this.players.values()].map(
      ({ id: playerId, nickname, look, role, x, y, alive, left, killReadyAt, meetingsLeft, seenBodies, handedOver, cover, tasksDone, repairs, eliminations }): StoredPlayer =>
        ({ id: playerId, nickname, look, role, x, y, alive, left, killReadyAt, meetingsLeft, seenBodies, handedOver, cover, tasksDone, repairs, eliminations }),
    );
    return structuredClone({
      id, settings, clock, durationMs, buttonReadyAt, players, bodies, nextBody, stats,
      world: this.world.store(), tasks: this.tasks.store(), sabotage: this.sabotage.store(), evidence: this.evidence.store(),
    });
  }

  private seat(index: number): Point {
    const spawn = this.data.map.spawns[index];
    if (!spawn) throw new Error("The map has fewer spawn points than players");
    return spawn;
  }

  private add({ id, nickname, look }: { id: number; nickname: string; look: Look }, at: Point, now: number): MatchPlayer {
    const player: MatchPlayer = {
      ...newMover(at, now), id, nickname, look: { ...look }, role: null, epoch: 0, loaded: false, left: false,
      regionId: this.data.map.regionAt(at)?.id ?? "", corrections: 0, killReadyAt: 0, meetingsLeft: this.settings.meetingsPerPlayer,
      openTask: null, answerReadyAt: 0, watchingCameras: false, seenBodies: [], handedOver: false, cover: [],
      tasksDone: 0, repairs: 0, eliminations: 0,
    };
    this.players.set(id, player);
    return player;
  }

  // ---- roles ----

  get living(): MatchPlayer[] {
    return [...this.players.values()].filter((p) => p.alive);
  }

  isAlive(id: number): boolean {
    return this.players.get(id)?.alive === true;
  }

  /** Deals the secret roles and everything that belongs to them. Happens once per match. */
  dealRoles(): void {
    const ids = [...this.players.keys()];
    const roles = dealRoles(ids, hackerCount(this.settings.hackers, ids.length));
    for (const player of this.players.values()) {
      player.role = roles.get(player.id) ?? "developer";
      if (player.role === "developer") this.tasks.deal(player.id, this.settings.tasksPerPlayer);
      else player.cover = this.tasks.coverFor(this.settings.tasksPerPlayer);
    }
    this.holdHackers();
  }

  /** At the start and after every meeting the Hackers have to wait first. */
  holdHackers(): void {
    const wait = Math.min(this.settings.killCooldown * 1000, this.clock === 0 ? OPENING_WAIT_MS : Infinity);
    for (const player of this.players.values()) if (player.role === "hacker") player.killReadyAt = this.clock + wait;
    this.sabotage.holdAbilities(this.clock + Math.min(this.settings.sabotageCooldown * 1000, OPENING_WAIT_MS));
    this.buttonReadyAt = this.clock + BUTTON_WAIT_MS;
  }

  /** For its owner only. */
  privateState(id: number): PrivateState | null {
    const player = this.players.get(id);
    if (!player?.role) return null;
    const { role, alive, meetingsLeft, cover } = player;
    const hacker: HackerState | null = role !== "hacker" ? null : {
      teammates: [...this.players.values()].filter((p) => p.role === "hacker" && p.id !== id).map((p) => p.id),
      killReadyMs: Math.max(0, player.killReadyAt - this.clock),
      killRange: KILL_RANGES[this.settings.killRange],
      abilities: ABILITIES.map((ability) => ({ id: ability, readyMs: this.sabotage.waitFor(ability, this.clock) })),
      cover,
    };
    return { role, alive, meetingsLeft, tasks: this.tasks.of(id), hacker };
  }

  // ---- positions ----

  get positions(): MatchPlayerState[] {
    return [...this.players.values()].filter((p) => !p.left).map(({ id, x, y }) => ({ id, x, y }));
  }

  /** What one player needs to build or rebuild the match on their screen. */
  snapshotFor(id: number, phase: RoomState): Omit<MatchSnapshot, "meeting"> {
    const player = this.players.get(id);
    const seen = this.bodies.filter((b) => player?.seenBodies.includes(b.bodyId));
    const hidden = new Set(this.bodies.filter((b) => !seen.includes(b)).map((b) => b.playerId));
    return {
      matchId: this.id,
      mapId: this.data.map.id,
      phase,
      epoch: player?.epoch ?? 0,
      running: phase !== "STARTING",
      you: this.privateState(id),
      players: this.positions,
      // Somebody who died unseen still counts as alive for this viewer.
      eliminated: [...this.players.values()].filter((p) => !p.alive && !p.left && !hidden.has(p.id)).map((p) => p.id),
      bodies: seen.map(toPublicBody),
      ...this.world.snapshot(),
      sabotages: this.sabotage.active.map((e) => this.sabotage.toPublic(e, this.clock)),
      tasks: this.tasks.progress(),
    };
  }

  /** The player has a new connection or a new scene, so their old tick count means nothing. */
  resync(id: number): void {
    const player = this.players.get(id);
    if (!player) return;
    player.epoch += 1;
    player.lastTick = -1;
    player.loaded = false;
    player.openTask = null;
    player.watchingCameras = false;
  }

  markLoaded(id: number): void {
    const player = this.players.get(id);
    if (player) player.loaded = true;
  }

  move(id: number, report: { tick: number; epoch: number; x: number; y: number }, now: number): MoveOutcome {
    const player = this.players.get(id);
    // Reports that were on their way when somebody was eliminated are normal.
    if (!player?.alive || report.epoch !== player.epoch) return { kind: "ignored" };
    const before = { x: player.x, y: player.y };
    const verdict = applyMove(player, report, now, this.data.map, this.world.solidDoors(now));
    if (verdict === "stale") return { kind: "ignored" };
    if (verdict !== "ok") {
      player.epoch += 1;
      player.corrections += 1;
      return { kind: "corrected", x: player.x, y: player.y, epoch: player.epoch, verdict };
    }
    if (Math.hypot(player.x - before.x, player.y - before.y) > 1) player.watchingCameras = false;
    this.pending.push([id, report.tick, round(player.x), round(player.y)]);
    this.trackRegion(player);
    return { kind: "accepted" };
  }

  private trackRegion(player: MatchPlayer): void {
    const region = this.data.map.regionAt(player);
    if (!region || region.id === player.regionId) return;
    player.regionId = region.id;
    if (this.data.map.badgeRooms.has(region.id)) {
      this.evidence.add("access", "public", this.clock, region.name, `{who} entered the ${region.name}`, [player.id]);
    }
  }

  drainMoves(): MoveSample[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Brings everyone to the meeting table. Movement reports from before are void. */
  gather(): void {
    this.pending = [];
    [...this.players.values()].filter((p) => !p.left).forEach((player, index) => {
      const { x, y } = this.seat(index);
      Object.assign(player, { x, y, epoch: player.epoch + 1, lastTick: -1, openTask: null, watchingCameras: false });
      player.regionId = this.data.map.regionAt(player)?.id ?? "";
    });
  }

  // ---- eliminations ----

  addBody(victim: MatchPlayer): Body {
    const body: Body = { bodyId: this.nextBody++, playerId: victim.id, nickname: victim.nickname, look: victim.look, x: round(victim.x), y: round(victim.y), at: this.clock };
    this.bodies.push(body);
    return body;
  }

  /** On this player's screen, on a camera picture they are watching, or they are out themselves. */
  canNotice(viewer: MatchPlayer, at: Point): boolean {
    if (viewer.left) return false;
    if (!viewer.alive) return true;
    if (contains({ x: viewer.x - VIEW.w / 2, y: viewer.y - VIEW.h / 2, ...VIEW }, at)) return true;
    return viewer.watchingCameras && !this.sabotage.isBroken("network") && this.data.map.cameras.some((c) => contains(c.view, at));
  }

  /** Bodies that came into somebody's view. Each player is told once per body. */
  discoverBodies(): { viewerId: number; body: PublicBody }[] {
    const out: { viewerId: number; body: PublicBody }[] = [];
    if (this.bodies.length === 0) return out;
    for (const viewer of this.players.values()) {
      for (const body of this.bodies) {
        if (viewer.seenBodies.includes(body.bodyId) || !this.canNotice(viewer, body)) continue;
        viewer.seenBodies.push(body.bodyId);
        out.push({ viewerId: viewer.id, body: toPublicBody(body) });
      }
    }
    return out;
  }

  clearBodies(): void {
    this.bodies = [];
    for (const player of this.players.values()) player.seenBodies = [];
  }

  /**
   * Gives unfinished work of eliminated Developers to the living. New work after a vote would tell
   * everybody which role was voted out. So it only happens together with the work of somebody who was
   * found dead, or when nobody has anything left to do. Somebody whose body was not found yet is left
   * out, for the same reason. Returns who got something new.
   */
  handOverTasks(bodiesFound: boolean): Set<number> {
    const isDeveloper = (p: MatchPlayer): boolean => p.role === "developer";
    const waiting = [...this.players.values()].filter((p) => isDeveloper(p) && !p.alive && !p.handedOver && (bodiesFound || !this.bodies.some((b) => b.playerId === p.id)));
    const workers = this.living.filter(isDeveloper).map((p) => p.id);
    const idle = workers.every((id) => this.tasks.of(id).every((t) => t.done));
    if (waiting.length === 0 || (!idle && !this.bodies.some((b) => waiting.some((p) => p.id === b.playerId)))) return new Set();
    for (const player of waiting) player.handedOver = true;
    return this.tasks.handOver(new Set(waiting.map((p) => p.id)), workers);
  }

  /** Somebody left the room for good. */
  leave(id: number): void {
    const player = this.players.get(id);
    if (!player) return;
    this.pending = this.pending.filter((sample) => sample[0] !== id);
    // Before roles are dealt nobody needs to know they were ever here.
    if (!player.role) this.players.delete(id);
    player.left = true;
    player.alive = false;
  }

  noteFor(record: EvidenceRecord): EvidenceEntry {
    return this.evidence.entryFor(record, this.clock);
  }
}

export const toPublicBody = ({ bodyId, playerId, nickname, look, x, y }: Body): PublicBody => ({ bodyId, playerId, nickname, look, x, y });
const round = (value: number): number => Math.round(value * 100) / 100;
