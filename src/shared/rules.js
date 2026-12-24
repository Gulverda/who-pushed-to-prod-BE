/** Limits shared by several modules. Movement numbers mirror scripts/player/movement_model.gd. */
export const ROOM_MIN_PLAYERS = 2;
export const ROOM_MAX_PLAYERS = 10;
export const CODE_LENGTH = 5;
/** No 0/O, 1/I/L or U, so codes survive being read out loud. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const NICKNAME_LENGTH = 14;
export const MAX_SPEED = 265;
export const PHYSICS_RATE = 60;
/** Matches how often the server sends collected movement. It sends nothing when nobody moved. */
export const TICK_MS = 33;
//# sourceMappingURL=rules.js.map