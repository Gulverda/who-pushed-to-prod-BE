import { RequestError } from "../../shared/errors.js";
import type { HackerState, TaskSummary, TeamProgress } from "../../shared/match-types.js";
import { pick, shuffled, type Random } from "../../utils/random.js";
import { definitionOf, puzzleOf, type GameData, type TaskDefinition } from "./game-data.js";
import type { MapObject } from "./office-map.js";
import type { Answer, Verdict } from "./puzzles/puzzle.js";

interface Task {
  id: string;
  owner: number;
  definitionId: string;
  stationId: string;
  /** Contains the solution, so it is only ever shown through view(). */
  puzzle: unknown;
  mistakes: number;
  earned: number;
  done: boolean;
}

export type StoredTasks = { tasks: Task[]; nextId: number };

/** Who has to do what, and how far the team is. Hackers have no entries here. */
export class TaskBoard {
  private tasks: Task[] = [];
  private nextId = 1;

  constructor(
    private readonly data: GameData,
    private readonly goalPercent: number,
    private readonly random: Random,
  ) {}

  /**
   * One task of every kind first, then random extras. Nobody gets the same definition twice, nor
   * two tasks at one station while others are free.
   */
  deal(owner: number, count: number): void {
    const usedStations: string[] = [];
    for (const definition of this.choose(count)) {
      const station = this.stationFor(definition, usedStations);
      if (!station) continue;
      usedStations.push(station.id);
      const puzzle = puzzleOf(this.data, definition.kind).create(definition.settings, this.random);
      this.tasks.push({ id: `t${this.nextId++}`, owner, definitionId: definition.id, stationId: station.id, puzzle, mistakes: 0, earned: 0, done: false });
    }
  }

  private choose(count: number): TaskDefinition[] {
    const pool = shuffled(this.data.tasks.filter((t) => !t.repair), this.random);
    const firstOfKind = pool.filter((t, i) => pool.findIndex((other) => other.kind === t.kind) === i);
    const rest = pool.filter((t) => !firstOfKind.includes(t));
    return shuffled([...firstOfKind, ...rest].slice(0, count), this.random);
  }

  private stationFor(definition: TaskDefinition, used: readonly string[]): MapObject | undefined {
    const options = [...this.data.map.objects.values()].filter((o) => definition.stations.includes(o.station));
    return pick(options.filter((o) => !used.includes(o.id)), this.random) ?? pick(options, this.random);
  }

  /** Believable places for a Hacker to stand. These are not tasks: they have no puzzle and no id. */
  coverFor(count: number): HackerState["cover"] {
    const used: string[] = [];
    return this.choose(count).flatMap((definition) => {
      const station = this.stationFor(definition, used);
      if (!station) return [];
      used.push(station.id);
      return [{ title: definition.title, station: station.id, room: this.data.map.roomName(station.roomId) }];
    });
  }

  of(owner: number): TaskSummary[] {
    return this.tasks.filter((t) => t.owner === owner).map((t) => this.summary(t));
  }

  private summary(task: Task): TaskSummary {
    const { kind, title, description, objective, points } = definitionOf(this.data, task.definitionId);
    const roomId = this.data.map.objects.get(task.stationId)?.roomId ?? "";
    return {
      id: task.id, kind, title, description, objective, repair: false, points, earned: task.earned,
      station: task.stationId, room: this.data.map.roomName(roomId), mistakes: task.mistakes, done: task.done,
    };
  }

  /** The player's unfinished task at this terminal, ready to be shown. */
  openAt(owner: number, stationId: string): { task: TaskSummary; view: Record<string, unknown> } | null {
    const task = this.tasks.find((t) => t.owner === owner && t.stationId === stationId && !t.done);
    if (!task) return null;
    return { task: this.summary(task), view: puzzleOf(this.data, definitionOf(this.data, task.definitionId).kind).view(task.puzzle) };
  }

  stationOf(owner: number, taskId: string): string {
    return this.find(owner, taskId).stationId;
  }

  private find(owner: number, taskId: string): Task {
    const task = this.tasks.find((t) => t.id === taskId && t.owner === owner);
    // The same answer for a wrong id and for somebody else's task.
    if (!task) throw new RequestError("NOT_AVAILABLE", "That task is not open.");
    if (task.done) throw new RequestError("NOT_AVAILABLE", "That task is already finished.");
    return task;
  }

  submit(owner: number, taskId: string, answer: Answer): { verdict: Verdict; summary: TaskSummary } {
    const task = this.find(owner, taskId);
    const definition = definitionOf(this.data, task.definitionId);
    const verdict = puzzleOf(this.data, definition.kind).submit(task.puzzle, answer);
    if (verdict.status === "wrong") task.mistakes += 1;
    if (verdict.status === "done") {
      task.done = true;
      task.earned = definition.points + (task.mistakes === 0 ? 1 : 0);
    }
    return { verdict, summary: this.summary(task) };
  }

  /**
   * Gives the unfinished work of people who are gone to the others, one task at a time. The total
   * stays the same, so losing somebody never brings the team closer to the goal.
   */
  handOver(gone: ReadonlySet<number>, remaining: readonly number[]): Set<number> {
    const receivers = new Set<number>();
    if (remaining.length === 0) return receivers;
    const open = (id: number): number => this.tasks.filter((t) => t.owner === id && !t.done).length;
    for (const task of this.tasks) {
      if (task.done || !gone.has(task.owner)) continue;
      const next = [...remaining].sort((a, b) => open(a) - open(b))[0];
      if (next === undefined) continue;
      task.owner = next;
      receivers.add(next);
    }
    return receivers;
  }

  progress(): TeamProgress {
    const all = this.tasks.length;
    const total = Math.ceil((all * this.goalPercent) / 100);
    const done = Math.min(total, this.tasks.filter((t) => t.done).length);
    return { done, total, percent: total === 0 ? 0 : Math.floor((done * 100) / total) };
  }

  get isFinished(): boolean {
    const { done, total } = this.progress();
    return total > 0 && done >= total;
  }

  /** The next correct answer. Only tests use this. */
  solution(taskId: string): Answer {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`No task ${taskId}`);
    return puzzleOf(this.data, definitionOf(this.data, task.definitionId).kind).solution(task.puzzle);
  }

  store(): StoredTasks {
    return structuredClone({ tasks: this.tasks, nextId: this.nextId });
  }

  restore(stored: StoredTasks): void {
    ({ tasks: this.tasks, nextId: this.nextId } = structuredClone(stored));
  }
}
