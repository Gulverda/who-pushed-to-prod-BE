import type { MatchSettings } from "./match-settings.js";

export type RoomState =
  | "WAITING_FOR_PLAYERS"
  | "LOBBY"
  | "STARTING"
  | "ROLE_ASSIGNMENT"
  | "IN_GAME"
  | "EMERGENCY_MEETING"
  | "VOTING"
  | "ELIMINATION"
  | "GAME_OVER";

export interface Look {
  developer: string;
  color: number;
  accessory: string;
}

export interface RoomSettings extends MatchSettings {
  maxPlayers: number;
  minPlayers: number;
}

/** Why the host cannot start right now. Empty when they can. */
export type StartBlocker = "" | "NOT_ENOUGH_PLAYERS" | "PLAYERS_NOT_READY" | "MATCH_RUNNING";

/**
 * What everyone in a room may know about a player. Never add session data here, and never anything
 * about the match: roles and who was eliminated are secrets, see match-types.ts.
 */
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
