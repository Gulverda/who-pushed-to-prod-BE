import type { ServerMessages, ServerMessageType } from "../../networking/protocol.js";
import type { RoomState } from "../../shared/room-types.js";

/** What a match needs from the room it runs in. Keeps the rules free of sockets and membership. */
export interface MatchHost {
  readonly state: RoomState;
  /** Changes the room's state and tells everyone. */
  enter(state: RoomState): void;
  send<T extends ServerMessageType>(playerId: number, type: T, payload: ServerMessages[T], replyTo?: number): void;
  broadcast<T extends ServerMessageType>(type: T, payload: ServerMessages[T], exceptId?: number): void;
  isConnected(playerId: number): boolean;
}
