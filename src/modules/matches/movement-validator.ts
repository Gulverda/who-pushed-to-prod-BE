import { MAX_SPEED, PHYSICS_RATE } from "../../shared/rules.js";
import type { OfficeMap, Point, Rect } from "./office-map.js";

export interface Mover extends Point {
  alive: boolean;
  /** Physics tick of the last accepted report, or -1 when the next one starts a new count. */
  lastTick: number;
  /** Pixels this player may still move, refilled by the server's own clock. */
  budget: number;
  budgetAt: number;
}

export type MoveVerdict = "ok" | "stale" | "dead" | "too_far" | "too_fast" | "blocked";

/** Largest jump in one report. Clients report every 3 physics frames, which is about 13 px. */
const MAX_STEP = 64;
/** Rounding and the push that walls give. */
const STEP_SLACK = 3;
/** Up to 0.9 s of movement can arrive at once after a network hiccup. It is late, not cheating. */
const BUDGET_CAP = MAX_SPEED * 0.9;
const BUDGET_RATE = MAX_SPEED * 1.06;

export function newMover(at: Point, now: number): Mover {
  return { x: at.x, y: at.y, alive: true, lastTick: -1, budget: BUDGET_CAP, budgetAt: now };
}

/**
 * Decides whether a reported position is possible, and applies it when it is.
 * Two speed limits work together: the client's own tick count limits every single step, and the
 * server's clock limits the total, so lying about ticks gains nothing.
 */
export function applyMove(mover: Mover, to: Point & { tick: number }, now: number, map: OfficeMap, solidDoors: Rect[]): MoveVerdict {
  if (!mover.alive) return "dead";
  if (to.tick <= mover.lastTick) return "stale";
  mover.budget = Math.min(BUDGET_CAP, mover.budget + (Math.max(0, now - mover.budgetAt) / 1000) * BUDGET_RATE);
  mover.budgetAt = now;
  const distance = Math.hypot(to.x - mover.x, to.y - mover.y);
  if (distance > MAX_STEP) return "too_far";
  // A door that closed on someone pushes them out faster than they can walk.
  const squeezed = map.isBlocked(mover, solidDoors);
  if (!squeezed && mover.lastTick >= 0) {
    const allowed = ((to.tick - mover.lastTick) / PHYSICS_RATE) * MAX_SPEED + STEP_SLACK;
    if (distance > allowed) return "too_fast";
  }
  if (distance > mover.budget) return "too_fast";
  if (squeezed ? map.isBlocked(to, solidDoors) : map.isPathBlocked(mover, to, solidDoors)) return "blocked";
  mover.budget -= distance;
  mover.lastTick = to.tick;
  mover.x = to.x;
  mover.y = to.y;
  return "ok";
}
