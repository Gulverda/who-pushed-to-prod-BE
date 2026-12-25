export type ErrorCode =
  | "INVALID_MESSAGE"
  | "RATE_LIMITED"
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "MATCH_IN_PROGRESS"
  | "ALREADY_IN_ROOM"
  | "NOT_IN_ROOM"
  | "BANNED"
  | "NOT_HOST"
  | "PLAYER_NOT_FOUND"
  | "COLOR_TAKEN"
  | "INVALID_SETTINGS"
  | "WRONG_STATE"
  | "NOT_ENOUGH_PLAYERS"
  | "PLAYERS_NOT_READY"
  | "TOO_FAR"
  | "NOT_AVAILABLE"
  | "DOORWAY_BLOCKED"
  | "DOOR_LOCKED"
  | "NOT_ALLOWED"
  | "NOT_ALIVE"
  | "ON_COOLDOWN"
  | "INVALID_TARGET"
  | "ALREADY_VOTED";

/** A request the server understood and refused. The message is safe to show to the player. */
export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RequestError";
  }
}
