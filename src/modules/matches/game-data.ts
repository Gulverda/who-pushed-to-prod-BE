import { readFileSync } from "node:fs";
import { OfficeMap } from "./office-map.js";
import { database, type Table } from "./puzzles/database.js";
import { firewall } from "./puzzles/firewall.js";
import { fixBug, type Snippet } from "./puzzles/fix-bug.js";
import { pipeline } from "./puzzles/pipeline.js";
import type { PuzzleKind, Settings } from "./puzzles/puzzle.js";
import { restartServer } from "./puzzles/restart-server.js";

export interface TaskDefinition {
  id: string;
  kind: string;
  title: string;
  description: string;
  objective: string;
  stations: string[];
  points: number;
  settings: Settings;
  repair?: boolean;
}

/** A system a Hacker can break. The client draws the same entry, see resources/configuration/sabotage.json. */
export interface SystemDefinition {
  id: string;
  ability: "malware" | "cicd";
  name: string;
  critical: boolean;
  seconds: number;
  offline_message: string;
  repair_task: string;
  takes_offline: string[];
}

export interface LockdownDefinition {
  id: string;
  name: string;
  doors: string[];
}

/** Everything the rules read from files. Loaded once and shared by all matches. */
export interface GameData {
  map: OfficeMap;
  tasks: readonly TaskDefinition[];
  systems: readonly SystemDefinition[];
  lockdowns: readonly LockdownDefinition[];
  lockdownSeconds: number;
  puzzles: Readonly<Record<string, PuzzleKind<unknown>>>;
}

export function loadGameData(folder: URL): GameData {
  const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(file, folder), "utf8")) as T;
  const sabotage = read<{ systems: SystemDefinition[]; lockdowns: LockdownDefinition[]; lockdown_seconds: number }>("sabotage.json");
  const kinds = {
    fix_bug: fixBug(read<{ snippets: Snippet[] }>("bug_snippets.json").snippets),
    restart_server: restartServer,
    firewall,
    database: database(read<{ tables: Table[] }>("database_tables.json").tables),
    pipeline,
  };
  return {
    map: OfficeMap.load(folder),
    tasks: read<{ tasks: TaskDefinition[] }>("tasks.json").tasks,
    systems: sabotage.systems,
    lockdowns: sabotage.lockdowns,
    lockdownSeconds: sabotage.lockdown_seconds,
    // Each kind only ever receives the state it created itself, because a task keeps its kind.
    puzzles: kinds as unknown as Record<string, PuzzleKind<unknown>>,
  };
}

export function definitionOf(data: GameData, taskId: string): TaskDefinition {
  const found = data.tasks.find((t) => t.id === taskId);
  if (!found) throw new Error(`Unknown task ${taskId}`);
  return found;
}

export function puzzleOf(data: GameData, kind: string): PuzzleKind<unknown> {
  const found = data.puzzles[kind];
  if (!found) throw new Error(`Unknown puzzle ${kind}`);
  return found;
}
