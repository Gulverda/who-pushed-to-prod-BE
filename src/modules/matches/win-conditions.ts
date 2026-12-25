import type { EndReason, Role, Winner } from "../../shared/match-types.js";

export interface Standing {
  players: Iterable<{ role: Role; alive: boolean }>;
  tasksDone: boolean;
  criticalFailure: boolean;
}

export interface Outcome {
  winner: Winner;
  reason: EndReason;
}

/** Decides whether the match is over. Called after every change that could matter. */
export function evaluate({ players, tasksDone, criticalFailure }: Standing): Outcome | null {
  let hackers = 0;
  let developers = 0;
  for (const { role, alive } of players) {
    if (!alive) continue;
    if (role === "hacker") hackers += 1;
    else developers += 1;
  }
  if (tasksDone) return { winner: "developers", reason: "TASKS_DONE" };
  if (hackers === 0) return { winner: "developers", reason: "HACKERS_REMOVED" };
  if (criticalFailure) return { winner: "hackers", reason: "CRITICAL_FAILURE" };
  if (hackers >= developers) return { winner: "hackers", reason: "HACKERS_OUTNUMBER" };
  return null;
}
