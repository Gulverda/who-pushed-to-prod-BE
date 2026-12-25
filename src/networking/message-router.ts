import type { RoomManager } from "../modules/rooms/room-manager.js";
import type { Session } from "../modules/players/session.js";
import type { ClientMessage } from "./protocol.js";

/** Turns checked messages into calls on the game. The player is always the connection's own session. */
export class MessageRouter {
  constructor(private readonly rooms: RoomManager) {}

  handle(session: Session, message: ClientMessage, now: number): void {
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
        return rooms.requireRoom(session).end(me);
      case "RETURN_TO_LOBBY":
        return rooms.requireRoom(session).skipResults(me);
      case "INTERACT_WITH_OBJECT":
        return rooms.requireRoom(session).requireMatch().actions.interact(me, message.payload.objectId, message.id, now);
      case "STOP_WATCHING":
        return rooms.requireRoom(session).running?.actions.stopWatching(me);
      case "SUBMIT_TASK":
        return rooms.requireRoom(session).requireMatch().actions.submitTask(me, message.payload, message.id, now);
      case "REPORT_BODY":
        return rooms.requireRoom(session).requireMatch().actions.report(me, message.payload.bodyId, now);
      case "ELIMINATE_PLAYER":
        return rooms.requireRoom(session).requireMatch().actions.eliminate(me, message.payload.targetId, now);
      case "USE_ABILITY":
        return rooms.requireRoom(session).requireMatch().actions.useAbility(me, message.payload, now);
      case "OPEN_LOGS":
        return rooms.requireRoom(session).requireMatch().actions.openLogs(me, message.id);
      case "TAMPER_LOG":
        return rooms.requireRoom(session).requireMatch().actions.tamperLog(me, message.payload);
      case "CAST_VOTE":
        return rooms.requireRoom(session).requireMatch().flow.vote(me, message.payload.targetId);
      case "SEND_CHAT":
        return rooms.requireRoom(session).requireMatch().flow.chat(me, message.payload.text, now);
      case "PRESENT_EVIDENCE":
        return rooms.requireRoom(session).requireMatch().flow.present(me, message.payload.entryId);
      case "HELLO":
      case "PING":
        // Handled by the gateway before a message gets here.
        return;
    }
  }
}
