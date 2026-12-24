import { RequestError } from "../../shared/errors.js";
const DOOR_COOLDOWN_MS = 400;
/** Someone who saw the door open a moment ago may still walk through. After this it is a wall. */
const DOOR_GRACE_MS = 350;
const LOG_LIMIT = 40;
/** Doors, lights and the badge log: everything in the office that all players share. */
export class WorldState {
    map;
    closedAt = new Map();
    dark = new Set();
    doorReadyAt = new Map();
    log = [];
    constructor(map) {
        this.map = map;
    }
    snapshot() {
        return { closedDoors: [...this.closedAt.keys()], darkRooms: [...this.dark] };
    }
    restore(data) {
        for (const id of data.closedDoors)
            if (this.map.doors.has(id))
                this.closedAt.set(id, -Infinity);
        for (const id of data.darkRooms)
            this.dark.add(id);
    }
    solidDoors(now) {
        const out = [];
        for (const [id, at] of this.closedAt) {
            const door = this.map.doors.get(id);
            if (door && now - at >= DOOR_GRACE_MS)
                out.push(door.collider);
        }
        return out;
    }
    /** Returns the new state (true is open), or null when the door was used a moment ago. */
    toggleDoor(object, people, now) {
        if (now < (this.doorReadyAt.get(object.id) ?? 0))
            return null;
        const open = !this.closedAt.has(object.id);
        if (open) {
            const strip = this.map.doors.get(object.id)?.collider;
            if (strip && [...people].some((p) => isNear(strip, p))) {
                throw new RequestError("DOORWAY_BLOCKED", "Someone is standing in the doorway.");
            }
            this.closedAt.set(object.id, now);
        }
        else {
            this.closedAt.delete(object.id);
        }
        this.doorReadyAt.set(object.id, now + DOOR_COOLDOWN_MS);
        return !open;
    }
    toggleLight(roomId) {
        if (this.dark.delete(roomId))
            return true;
        this.dark.add(roomId);
        return false;
    }
    recordEntry(handle, room, now) {
        this.log.unshift({ at: now, handle, room });
        this.log.length = Math.min(this.log.length, LOG_LIMIT);
    }
    readLog(now) {
        return this.log.map((entry) => ({ secondsAgo: Math.floor((now - entry.at) / 1000), handle: entry.handle, room: entry.room }));
    }
}
function isNear(r, p) {
    const margin = 17;
    return p.x > r.x - margin && p.x < r.x + r.w + margin && p.y > r.y - margin && p.y < r.y + r.h + margin;
}
//# sourceMappingURL=world-state.js.map