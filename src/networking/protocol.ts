import { z } from "zod";
import { CODE_LENGTH, ROOM_MAX_PLAYERS, ROOM_MIN_PLAYERS } from "../shared/rules.js";
import type { ErrorCode } from "../shared/errors.js";
import type { LeaveReason, PublicPlayer, PublicRoom } from "../shared/room-types.js";

/** Raise this whenever an old client could misunderstand the new messages. */
export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 2048;

/** WebSocket close codes. The client decides from these whether reconnecting makes sense. */
export const CloseCode = {
  SHUTDOWN: 1001,
  PROTOCOL_MISMATCH: 4000,
  SESSION_REPLACED: 4001,
  BAD_MESSAGES: 4002,
  RATE_LIMITED: 4003,
  HELLO_TIMEOUT: 4004,
} as const;

const lookSchema = z.strictObject({
  developer: z.string().max(24),
  color: z.int().min(0).max(63),
  accessory: z.string().max(24),
});
const playerCount = z.int().min(ROOM_MIN_PLAYERS).max(ROOM_MAX_PLAYERS);
const coordinate = z.number().min(-10_000).max(10_000);
const empty = z.strictObject({});

/** Every message a client may send. Unknown types and unknown fields are refused. */
export const clientMessages = {
  HELLO: z.strictObject({
    nickname: z.string().max(64),
    look: lookSchema,
    sessionToken: z.string().max(64).default(""),
  }),
  PING: z.strictObject({ sentAt: z.number() }),
  CREATE_ROOM: z.strictObject({ maxPlayers: playerCount.optional(), minPlayers: playerCount.optional() }),
  JOIN_ROOM: z.strictObject({ code: z.string().max(CODE_LENGTH * 3) }),
  LEAVE_ROOM: empty,
  PLAYER_READY: empty,
  PLAYER_UNREADY: empty,
  UPDATE_APPEARANCE: z.strictObject({ look: lookSchema }),
  UPDATE_ROOM_SETTINGS: z.strictObject({ maxPlayers: playerCount, minPlayers: playerCount }),
  KICK_PLAYER: z.strictObject({ playerId: z.int().positive() }),
  START_MATCH: empty,
  MATCH_LOADED: empty,
  END_MATCH: empty,
  /** tick counts the client's physics frames. epoch is the number of the last correction it applied. */
  PLAYER_MOVEMENT: z.strictObject({
    tick: z.int().min(0),
    epoch: z.int().min(0),
    x: coordinate,
    y: coordinate,
  }),
  INTERACT_WITH_OBJECT: z.strictObject({ objectId: z.string().max(48) }),
} as const;

export type ClientMessageType = keyof typeof clientMessages;
export type ClientPayload<T extends ClientMessageType> = z.infer<(typeof clientMessages)[T]>;

export type ClientMessage = {
  [T in ClientMessageType]: { type: T; id: number; payload: ClientPayload<T> };
}[ClientMessageType];

const envelope = z.strictObject({
  v: z.int(),
  type: z.string().max(40),
  id: z.int().min(0).default(0),
  payload: z.unknown(),
});

export interface MatchPlayerState {
  id: number;
  x: number;
  y: number;
}

export interface MatchSnapshot {
  matchId: string;
  mapId: string;
  /** Everyone has the same role in Phase 3. Secret roles must only ever be sent to their owner. */
  role: "TEST_DEVELOPER";
  /** Correction number the receiving client has to use from now on. */
  epoch: number;
  running: boolean;
  players: MatchPlayerState[];
  closedDoors: string[];
  darkRooms: string[];
}

/** [player id, sender's physics tick, x, y] */
export type MoveSample = [number, number, number, number];

export interface ServerMessages {
  WELCOME: { sessionToken: string; resumed: boolean; inRoom: boolean; reconnectGraceMs: number };
  PONG: { sentAt: number };
  /** The connection is about to be closed. */
  CONNECTION_ERROR: { code: string; message: string };
  /** One request was refused. The connection stays open. */
  REQUEST_REJECTED: { request: string; code: ErrorCode; message: string };
  ROOM_CREATED: { you: number; room: PublicRoom };
  ROOM_JOINED: { you: number; room: PublicRoom };
  ROOM_LEFT: { reason: LeaveReason };
  ROOM_STATE_UPDATED: { room: PublicRoom };
  PLAYER_JOINED: { player: PublicPlayer };
  PLAYER_LEFT: { playerId: number; nickname: string; reason: LeaveReason };
  PLAYER_READY_CHANGED: { playerId: number; ready: boolean };
  PLAYER_CONNECTION_CHANGED: { playerId: number; nickname: string; connected: boolean };
  HOST_CHANGED: { playerId: number; nickname: string };
  /** Load the map now. Also sent to a player who reconnects during a match. */
  MATCH_STARTING: MatchSnapshot;
  MATCH_STARTED: { matchId: string };
  MATCH_ENDED: { matchId: string; durationMs: number; returnToLobbyMs: number };
  PLAYER_MOVEMENT_UPDATED: { moves: MoveSample[] };
  PLAYER_POSITION_CORRECTED: { x: number; y: number; epoch: number };
  PLAYER_INTERACTED: { playerId: number; objectId: string };
  WORLD_OBJECT_CHANGED: { kind: "door" | "light"; objectId: string; on: boolean };
  /** Sent only to the player who used the object. */
  INTERACTION_GRANTED: { objectId: string; use: string; entries?: LogEntry[] };
  SERVER_SHUTDOWN: { message: string };
}

export interface LogEntry {
  secondsAgo: number;
  handle: string;
  room: string;
}

export type ServerMessageType = keyof ServerMessages;

export function encode<T extends ServerMessageType>(type: T, payload: ServerMessages[T], replyTo = 0): string {
  return JSON.stringify(replyTo > 0 ? { v: PROTOCOL_VERSION, type, replyTo, payload } : { v: PROTOCOL_VERSION, type, payload });
}

export type DecodeResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; reason: "version" | "invalid"; detail: string; type: string; id: number };

export function decode(text: string): DecodeResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "invalid", detail: "not JSON", type: "", id: 0 };
  }
  // Checked before anything else: a client from another version may use a different envelope.
  if (typeof raw === "object" && raw !== null && "v" in raw && raw.v !== PROTOCOL_VERSION) {
    return { ok: false, reason: "version", detail: `client uses protocol ${String(raw.v)}`, type: "", id: 0 };
  }
  const outer = envelope.safeParse(raw);
  if (!outer.success) return { ok: false, reason: "invalid", detail: "bad envelope", type: "", id: 0 };
  const { type, id, payload } = outer.data;
  if (!Object.hasOwn(clientMessages, type)) {
    return { ok: false, reason: "invalid", detail: "unknown message type", type: "", id };
  }
  const known = type as ClientMessageType;
  const inner = clientMessages[known].safeParse(payload ?? {});
  if (!inner.success) return { ok: false, reason: "invalid", detail: "bad payload", type: known, id };
  return { ok: true, message: { type: known, id, payload: inner.data } as ClientMessage };
}
