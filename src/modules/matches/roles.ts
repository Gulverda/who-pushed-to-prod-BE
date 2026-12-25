import type { Role } from "../../shared/match-types.js";
import { secureRandom, shuffled, type Random } from "../../utils/random.js";

/** Deals secret roles. Every player has the same chance, whoever hosts or joined first. */
export function dealRoles(ids: readonly number[], hackers: number, random: Random = secureRandom): Map<number, Role> {
  const chosen = new Set(shuffled(ids, random).slice(0, hackers));
  return new Map(ids.map((id) => [id, chosen.has(id) ? "hacker" : "developer"]));
}
