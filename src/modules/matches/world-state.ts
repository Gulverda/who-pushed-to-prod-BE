import { RequestError } from "../../shared/errors.js";
import type { MapObject, OfficeMap, Point, Rect } from "./office-map.js";

const DOOR_COOLDOWN_MS = 400;
/** Someone who saw the door open a moment ago may still walk through. After this it is a wall. */
const DOOR_GRACE_MS = 350;

export interface WorldSnapshot {
  closedDoors: string[];
  darkRooms: string[];
  lockedDoors: string[];
}

export interface StoredWorld extends WorldSnapshot {
  reopen: string[];
}

/** Doors and lights: everything in the office that all players share. */
export class WorldState {
  private readonly closedAt = new Map<string, number>();
  private readonly dark = new Set<string>();
  private readonly doorReadyAt = new Map<string, number>();
  /** Doors in a lockdown, and whether each was open before. */
  private readonly locked = new Map<string, boolean>();

  constructor(private readonly map: OfficeMap) {}

  snapshot(): WorldSnapshot {
    return { closedDoors: [...this.closedAt.keys()], darkRooms: [...this.dark], lockedDoors: [...this.locked.keys()] };
  }

  /** snapshot() plus what only the server needs: which locked doors open again afterwards. */
  store(): StoredWorld {
    return { ...this.snapshot(), reopen: [...this.locked].filter(([, open]) => open).map(([id]) => id) };
  }

  restore(data: StoredWorld): void {
    for (const id of data.closedDoors) if (this.map.doors.has(id)) this.closedAt.set(id, -Infinity);
    for (const id of data.darkRooms) this.dark.add(id);
    for (const id of data.lockedDoors) this.locked.set(id, data.reopen.includes(id));
  }

  solidDoors(now: number): Rect[] {
    const out: Rect[] = [];
    for (const [id, at] of this.closedAt) {
      const door = this.map.doors.get(id);
      if (door && now - at >= DOOR_GRACE_MS) out.push(door.collider);
    }
    return out;
  }

  /** Returns the new state (true is open), or null when the door was used a moment ago. */
  toggleDoor(object: MapObject, people: Iterable<Point>, now: number): boolean | null {
    if (this.locked.has(object.id)) throw new RequestError("DOOR_LOCKED", "Lockdown. This door will not move for now.");
    if (now < (this.doorReadyAt.get(object.id) ?? 0)) return null;
    const open = !this.closedAt.has(object.id);
    if (open) {
      const strip = this.map.doors.get(object.id)?.collider;
      if (strip && [...people].some((p) => isNear(strip, p))) {
        throw new RequestError("DOORWAY_BLOCKED", "Someone is standing in the doorway.");
      }
      this.closedAt.set(object.id, now);
    } else {
      this.closedAt.delete(object.id);
    }
    this.doorReadyAt.set(object.id, now + DOOR_COOLDOWN_MS);
    return !open;
  }

  toggleLight(roomId: string): boolean {
    if (this.dark.delete(roomId)) return true;
    this.dark.add(roomId);
    return false;
  }

  /** Locks these doors. They close by themselves, see closeLocked(). */
  lock(doorIds: readonly string[]): void {
    for (const id of doorIds) this.locked.set(id, !this.closedAt.has(id));
  }

  /** Closes every locked door that nobody stands in. Returns the ones that just closed. */
  closeLocked(people: Iterable<Point>, now: number): string[] {
    const crowd = [...people];
    const closing = [...this.locked.keys()].filter((id) => {
      const strip = this.map.doors.get(id)?.collider;
      return strip && !this.closedAt.has(id) && !crowd.some((p) => isNear(strip, p));
    });
    for (const id of closing) this.closedAt.set(id, now);
    return closing;
  }

  /** Ends a lockdown. Returns the doors that open again. */
  unlock(doorIds: readonly string[]): string[] {
    const opening = doorIds.filter((id) => this.locked.get(id) === true && this.closedAt.has(id));
    for (const id of doorIds) this.locked.delete(id);
    for (const id of opening) this.closedAt.delete(id);
    return opening;
  }
}

function isNear(r: Rect, p: Point): boolean {
  const margin = 17;
  return p.x > r.x - margin && p.x < r.x + r.w + margin && p.y > r.y - margin && p.y < r.y + r.h + margin;
}
