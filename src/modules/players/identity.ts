import { NICKNAME_LENGTH } from "../../shared/rules.js";
import type { Look } from "../../shared/room-types.js";

export const COLOR_COUNT = 10;
const DEVELOPERS = new Set(["pixel", "kernel", "pipeline", "assert", "hash", "query", "commit", "sudo"]);
const ACCESSORIES = new Set(["none", "headphones", "party_hat", "rubber_duck", "tinfoil", "cat_ears", "propeller", "shades"]);

const take = (text: string, length: number): string => [...text].slice(0, length).join("");

/** Same rule as Profile.clean_name() in the client: letters of any alphabet, digits, _ - and . */
export function cleanNickname(raw: string): string {
  const allowed = [...raw.normalize("NFC").trim().replaceAll(" ", "_")].filter((c) => /[\p{L}\p{N}_.-]/u.test(c)).join("");
  return take(allowed, NICKNAME_LENGTH) || "new_hire";
}

/** Adds _2, _3 and so on when somebody in the room already has this name, ignoring upper and lower case. */
export function uniqueNickname(wanted: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  if (!used.has(wanted.toLowerCase())) return wanted;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const candidate = take(wanted, NICKNAME_LENGTH - suffix.length) + suffix;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** Unknown values fall back to defaults, exactly like CharacterLook.from_dict() in the client. */
export function cleanLook(look: Look): Look {
  return {
    developer: DEVELOPERS.has(look.developer) ? look.developer : "pixel",
    color: Math.min(Math.max(0, look.color), COLOR_COUNT - 1),
    accessory: ACCESSORIES.has(look.accessory) ? look.accessory : "none",
  };
}

/** Everyone in a room has their own colour. Returns the wanted one, or the next that is free. */
export function freeColor(wanted: number, taken: Iterable<number>): number {
  const used = new Set(taken);
  for (let step = 0; step < COLOR_COUNT; step++) {
    const color = (wanted + step) % COLOR_COUNT;
    if (!used.has(color)) return color;
  }
  return wanted;
}
