import type { Random } from "../../../utils/random.js";

/** Same shape as TaskPuzzle.verdict() in the client. Extra keys tell the mini-game what to mark. */
export interface Verdict {
  status: "wrong" | "step" | "done";
  message: string;
  [extra: string]: unknown;
}

export type Answer = string | number | (string | number)[];
export type Settings = Record<string, unknown>;

/**
 * The rules of one mini-game. Mirrors scripts/tasks/puzzles in the client, which single player uses.
 * State is plain data, so a running match can be saved. It contains the solution and never leaves
 * the server: players only get view() and verdicts.
 */
export interface PuzzleKind<S> {
  create(settings: Settings, random: Random): S;
  view(state: S): Record<string, unknown>;
  /** Judges an answer and moves the state forward. */
  submit(state: S, answer: Answer): Verdict;
  /** The next correct answer. Only tests use this. */
  solution(state: S): Answer;
}

export const number = (value: unknown, fallback: number): number => (typeof value === "number" ? value : fallback);
export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);

/** True when the answer has exactly the same items as expected, in any order. */
export function sameItems(answer: Answer, expected: readonly string[]): answer is string[] {
  return Array.isArray(answer) && answer.length === expected.length && expected.every((item) => answer.includes(item));
}
