/** Turns checked messages into calls on the game. The player is always the connection's own session. */
export class MessageRouter {
    rooms;
    constructor(rooms) {
        this.rooms = rooms;
    }
    handle(session, message, now) {
        const { rooms } = this;
        const me = session.memberId;
        switch (message.type) {
            case "PLAYER_MOVEMENT":
                return rooms.roomOf(session)?.move(me, message.payload, now);
            case "CREATE_ROOM":
                return rooms.create(session, message.payload, message.id);
            case "JOIN_ROOM":
                return rooms.join(session, message.payload.code, message.id);
            case "LEAVE_ROOM":
                return rooms.leave(session, message.id);
            case "PLAYER_READY":
                return rooms.requireRoom(session).setReady(me, true);
            case "PLAYER_UNREADY":
                return rooms.requireRoom(session).setReady(me, false);
            case "UPDATE_APPEARANCE":
                return rooms.requireRoom(session).setLook(me, message.payload.look);
            case "UPDATE_ROOM_SETTINGS":
                return rooms.requireRoom(session).updateSettings(me, message.payload);
            case "KICK_PLAYER":
                return rooms.requireRoom(session).kick(me, message.payload.playerId);
            case "START_MATCH":
                return rooms.requireRoom(session).start(me, now);
            case "MATCH_LOADED":
                return rooms.requireRoom(session).markLoaded(me, now);
            case "END_MATCH":
                return rooms.requireRoom(session).end(me, now);
            case "INTERACT_WITH_OBJECT":
                return rooms.requireRoom(session).interact(me, message.payload.objectId, message.id, now);
            case "HELLO":
            case "PING":
                // Handled by the gateway before a message gets here.
                return;
        }
    }
}
//# sourceMappingURL=message-router.js.map