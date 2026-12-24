export type RoomState = "WAITING_FOR_PLAYERS" | "LOBBY" | "STARTING" | "IN_GAME" | "FINISHED";

export interface Look {
  developer: string;
  color: number;
  accessory: string;
}

export interface RoomSettings {
  maxPlayers: number;
  minPlayers: number;
}

/** Why the host cannot start right now. Empty when they can. */
export type StartBlocker = "" | "NOT_ENOUGH_PLAYERS" | "PLAYERS_NOT_READY" | "MATCH_RUNNING";

/** What everyone in a room may know about a player. Never add session data here. */
export interface PublicPlayer {
  id: number;
  nickname: string;
  look: Look;
  ready: boolean;
  connected: boolean;
}

export interface PublicRoom {
  code: string;
  state: RoomState;
  revision: number;
  hostId: number;
  settings: RoomSettings;
  startBlocker: StartBlocker;
  players: PublicPlayer[];
}

export type LeaveReason = "LEFT" | "KICKED" | "TIMEOUT";
