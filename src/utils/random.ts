import { randomInt } from "node:crypto";

/** Returns a whole number from 0 up to, but not including, the limit. Tests pass a predictable one. */
export type Random = (limit: number) => number;

/** Cannot be predicted from earlier results, which matters for secret roles. */
export const secureRandom: Random = (limit) => randomInt(limit);

export function shuffled<T>(list: readonly T[], random: Random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** A shuffle that never returns the original order, so a puzzle never starts solved. */
export function scrambled<T>(list: readonly T[], random: Random): T[] {
  let out = shuffled(list, random);
  while (list.length > 1 && out.every((item, i) => item === list[i])) out = shuffled(list, random);
  return out;
}

export function pick<T>(list: readonly T[], random: Random): T | undefined {
  return list.length === 0 ? undefined : list[random(list.length)];
}
