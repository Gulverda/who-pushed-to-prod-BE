import type { RoomState } from "../../shared/room-types.js";

/** Every legal change of a room. Anything else is a bug and throws. */
const ALLOWED: Record<RoomState, readonly RoomState[]> = {
  WAITING_FOR_PLAYERS: ["LOBBY"],
  LOBBY: ["WAITING_FOR_PLAYERS", "STARTING"],
  // Back to the lobby when too many people left while the map was loading.
  STARTING: ["ROLE_ASSIGNMENT", "LOBBY"],
  ROLE_ASSIGNMENT: ["IN_GAME", "GAME_OVER"],
  IN_GAME: ["EMERGENCY_MEETING", "GAME_OVER"],
  EMERGENCY_MEETING: ["VOTING", "GAME_OVER"],
  VOTING: ["ELIMINATION", "GAME_OVER"],
  ELIMINATION: ["IN_GAME", "GAME_OVER"],
  GAME_OVER: ["LOBBY"],
};

export function canChange(from: RoomState, to: RoomState): boolean {
  return ALLOWED[from].includes(to);
}

/** Roles are dealt and the result is not known yet. */
export function isPlaying(state: RoomState): boolean {
  return ["ROLE_ASSIGNMENT", "IN_GAME", "EMERGENCY_MEETING", "VOTING", "ELIMINATION"].includes(state);
}
