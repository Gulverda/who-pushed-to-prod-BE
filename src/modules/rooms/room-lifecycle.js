/** Every legal change of a room. Anything else is a bug and throws. */
const ALLOWED = {
    WAITING_FOR_PLAYERS: ["LOBBY"],
    LOBBY: ["WAITING_FOR_PLAYERS", "STARTING"],
    STARTING: ["IN_GAME"],
    IN_GAME: ["FINISHED"],
    FINISHED: ["LOBBY"],
};
export function canChange(from, to) {
    return ALLOWED[from].includes(to);
}
//# sourceMappingURL=room-lifecycle.js.map