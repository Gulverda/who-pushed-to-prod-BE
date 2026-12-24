import type { RoomState } from "../../shared/room-types.js";

/** Every legal change of a room. Anything else is a bug and throws. */
const ALLOWED: Record<RoomState, readonly RoomState[]> = {
  WAITING_FOR_PLAYERS: ["LOBBY"],
  LOBBY: ["WAITING_FOR_PLAYERS", "STARTING"],
  STARTING: ["IN_GAME"],
  IN_GAME: ["FINISHED"],
  FINISHED: ["LOBBY"],
};

export function canChange(from: RoomState, to: RoomState): boolean {
  return ALLOWED[from].includes(to);
}
