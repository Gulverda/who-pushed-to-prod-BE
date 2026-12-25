import { randomUUID } from "node:crypto";
import { RequestError } from "../../shared/errors.js";
import type { AbilityId, PublicSabotage, TaskSummary } from "../../shared/match-types.js";
import { secureRandom, type Random } from "../../utils/random.js";
import { definitionOf, puzzleOf, type GameData, type SystemDefinition } from "./game-data.js";
import type { Answer, Verdict } from "./puzzles/puzzle.js";

export interface SabotageEvent {
  id: string;
  type: "malware" | "cicd" | "lockdown";
  target: string;
  /** Server only. toPublic() leaves it out. */
  startedBy: number;
  /** In match time, which stands still during meetings. */
  startedAt: number;
  durationMs: number;
  status: "active" | "repaired" | "expired";
  critical: boolean;
  /** Everyone repairs their own copy of the job. The first to finish repairs the system. */
  repairs: Record<number, unknown>;
}

export type StoredSabotage = { events: SabotageEvent[]; readyAt: Partial<Record<AbilityId, number>> };

const REPAIR_PREFIX = "fix_";

/** What is broken right now, for how long, and what that takes away. Rules only, no messages. */
export class SabotageBoard {
  private events: SabotageEvent[] = [];
  /** Shared by all Hackers of a match, so two of them cannot take turns without a pause. */
  private readyAt: Partial<Record<AbilityId, number>> = {};

  constructor(
    private readonly data: GameData,
    private readonly options: { cooldownMs: number; criticalWins: boolean },
    private readonly random: Random = secureRandom,
  ) {}

  get active(): SabotageEvent[] {
    return this.events.filter((e) => e.status === "active");
  }

  get total(): number {
    return this.events.length;
  }

  /** Milliseconds until an ability can be used again. */
  waitFor(ability: AbilityId, clock: number): number {
    return Math.max(0, (this.readyAt[ability] ?? 0) - clock);
  }

  holdAbilities(until: number): void {
    for (const ability of ["malware", "cicd", "lockdown", "logs"] as const) this.readyAt[ability] = Math.max(until, this.readyAt[ability] ?? 0);
  }

  requireReady(ability: AbilityId, clock: number): void {
    const wait = this.waitFor(ability, clock);
    if (wait > 0) throw new RequestError("ON_COOLDOWN", `Ready again in ${Math.ceil(wait / 1000)} s.`);
  }

  useLogs(clock: number): void {
    this.readyAt.logs = clock + this.options.cooldownMs;
  }

  start(type: SabotageEvent["type"], target: string, startedBy: number, clock: number): SabotageEvent {
    this.requireReady(type, clock);
    const event = type === "lockdown" ? this.lockdown(target) : this.breakSystem(type, target);
    const started: SabotageEvent = { ...event, id: randomUUID(), type, target, startedBy, startedAt: clock, status: "active", repairs: {} };
    this.events.push(started);
    // Counted from the end, so a long failure is not followed at once by the next one.
    this.readyAt[type] = clock + started.durationMs + this.options.cooldownMs;
    return started;
  }

  private lockdown(target: string): Pick<SabotageEvent, "durationMs" | "critical"> {
    if (!this.data.lockdowns.some((l) => l.id === target)) throw new RequestError("NOT_AVAILABLE", "That area cannot be locked.");
    if (this.active.some((e) => e.type === "lockdown")) throw new RequestError("NOT_AVAILABLE", "A lockdown is already running.");
    return { durationMs: this.data.lockdownSeconds * 1000, critical: false };
  }

  private breakSystem(type: "malware" | "cicd", target: string): Pick<SabotageEvent, "durationMs" | "critical"> {
    const system = this.data.systems.find((s) => s.id === target && s.ability === type);
    if (!system) throw new RequestError("NOT_AVAILABLE", "That system cannot be attacked.");
    if (this.active.some((e) => e.type !== "lockdown")) throw new RequestError("NOT_AVAILABLE", "Another system is still broken.");
    return { durationMs: system.seconds * 1000, critical: system.critical && this.options.criticalWins };
  }

  /** Ends what has run out of time. */
  expire(clock: number): SabotageEvent[] {
    const over = this.active.filter((e) => clock - e.startedAt >= e.durationMs);
    for (const event of over) event.status = "expired";
    return over;
  }

  endLockdowns(): SabotageEvent[] {
    const over = this.active.filter((e) => e.type === "lockdown");
    for (const event of over) event.status = "expired";
    return over;
  }

  doorsOf(event: SabotageEvent): string[] {
    return this.data.lockdowns.find((l) => l.id === event.target)?.doors ?? [];
  }

  isBroken(target: string): boolean {
    return this.active.some((e) => e.target === target);
  }

  get hasCritical(): boolean {
    return this.active.some((e) => e.critical);
  }

  private systemOf(event: SabotageEvent): SystemDefinition | undefined {
    return this.data.systems.find((s) => s.id === event.target);
  }

  private repairableAt(station: string): { event: SabotageEvent; system: SystemDefinition } | null {
    for (const event of this.active) {
      const system = this.systemOf(event);
      if (system && definitionOf(this.data, system.repair_task).stations.includes(station)) return { event, system };
    }
    return null;
  }

  /** Why this kind of terminal does not work now, or "". */
  offlineReason(station: string): string {
    for (const event of this.active) {
      const system = this.systemOf(event);
      if (system?.takes_offline.includes(station)) return system.offline_message;
    }
    return "";
  }

  /** The repair job at this terminal, or null when nothing here needs repair. */
  openRepair(playerId: number, station: string, stationId: string, room: string): { task: TaskSummary; view: Record<string, unknown> } | null {
    const found = this.repairableAt(station);
    if (!found) return null;
    const definition = definitionOf(this.data, found.system.repair_task);
    const kind = puzzleOf(this.data, definition.kind);
    const puzzle = (found.event.repairs[playerId] ??= kind.create(definition.settings, this.random));
    const { title, description, objective } = definition;
    const task: TaskSummary = {
      id: REPAIR_PREFIX + found.event.id, kind: definition.kind, title, description, objective, repair: true,
      points: 0, earned: 0, station: stationId, room, mistakes: 0, done: false,
    };
    return { task, view: kind.view(puzzle) };
  }

  isRepair(taskId: string): boolean {
    return taskId.startsWith(REPAIR_PREFIX);
  }

  submitRepair(playerId: number, taskId: string, station: string, answer: Answer): { verdict: Verdict; repaired: SabotageEvent | null } {
    const found = this.repairableAt(station);
    if (!found || REPAIR_PREFIX + found.event.id !== taskId) throw new RequestError("NOT_AVAILABLE", "That is already repaired.");
    const puzzle = found.event.repairs[playerId];
    if (puzzle === undefined) throw new RequestError("NOT_AVAILABLE", "That task is not open.");
    const verdict = puzzleOf(this.data, definitionOf(this.data, found.system.repair_task).kind).submit(puzzle, answer);
    if (verdict.status === "done") found.event.status = "repaired";
    return { verdict, repaired: verdict.status === "done" ? found.event : null };
  }

  /** A repaired system gives the Hackers their tool back sooner than one that ran its course. */
  shortenCooldown(event: SabotageEvent, clock: number): void {
    this.readyAt[event.type] = Math.min(this.readyAt[event.type] ?? Infinity, clock + this.options.cooldownMs);
  }

  toPublic(event: SabotageEvent, clock: number): PublicSabotage {
    const { id, type, target, critical, startedAt, durationMs } = event;
    return { id, type, target, critical, remainingMs: Math.max(0, startedAt + durationMs - clock), doors: type === "lockdown" ? this.doorsOf(event) : [] };
  }

  /** The solution of a player's open repair job. Only tests use this. */
  solution(playerId: number): Answer {
    const event = this.active.find((e) => e.repairs[playerId] !== undefined);
    const system = event && this.systemOf(event);
    if (!event || !system) throw new Error("no open repair");
    return puzzleOf(this.data, definitionOf(this.data, system.repair_task).kind).solution(event.repairs[playerId]);
  }

  store(): StoredSabotage {
    return structuredClone({ events: this.events, readyAt: this.readyAt });
  }

  restore(stored: StoredSabotage): void {
    ({ events: this.events, readyAt: this.readyAt } = structuredClone(stored));
  }
}
