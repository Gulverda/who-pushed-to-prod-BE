import type { MatchSnapshot } from "../../networking/protocol.js";
import { RequestError } from "../../shared/errors.js";
import type { MatchResult, MeetingView } from "../../shared/match-types.js";
import { pick, secureRandom } from "../../utils/random.js";
import { contains } from "./office-map.js";
import { cleanChat, Meeting, type StoredMeeting } from "./meeting.js";
import type { MatchHost } from "./match-host.js";
import type { Match } from "./match.js";
import type { SabotageEvent } from "./sabotage-board.js";
import { evaluate, type Outcome } from "./win-conditions.js";

export interface PhaseTimings {
  revealMs: number;
  voteResultMs: number;
  resultsMs: number;
}

export interface StoredFlow {
  leftMs: number;
  meeting: StoredMeeting | null;
  outcome: Outcome | null;
  cameraInMs: number;
}

const CAMERA_EVERY_MS = 12_000;
const CHAT_EVERY_MS = 600;
const PRESENT_LIMIT = 3;

/**
 * Moves a match through its phases: roles, play, meeting, vote, result, end. Every phase counts down
 * remaining time instead of naming an end time, so all of it can pause and survive a restart.
 */
export class MatchFlow {
  meeting: Meeting | null = null;
  outcome: Outcome | null = null;
  private leftMs = 0;
  private cameraInMs = CAMERA_EVERY_MS;
  private lastTickAt: number | null = null;
  private criticalFailure = false;
  private readonly chatReadyAt = new Map<number, number>();

  constructor(
    private readonly match: Match,
    private readonly host: MatchHost,
    private readonly timings: PhaseTimings,
  ) {}

  // ---- phases ----

  /** Everyone has the map. Deals the roles and tells each player only their own. */
  begin(): void {
    this.match.dealRoles();
    this.leftMs = this.timings.revealMs;
    this.host.enter("ROLE_ASSIGNMENT");
    for (const id of this.match.players.keys()) {
      const you = this.match.privateState(id);
      if (you) this.host.send(id, "ROLE_ASSIGNED", { you, tasks: this.match.tasks.progress(), revealMs: this.leftMs });
    }
  }

  tick(now: number): void {
    const elapsed = this.lastTickAt === null ? 0 : now - this.lastTickAt;
    this.lastTickAt = now;
    if (this.host.state === "STARTING" || this.host.state === "LOBBY") return;
    // With nobody there, for example right after a server restart, the match waits.
    if (![...this.match.players.keys()].some((id) => this.host.isConnected(id))) return;
    this.advance(elapsed, now);
  }

  private advance(elapsed: number, now: number): void {
    const { state } = this.host;
    if (state !== "GAME_OVER") this.match.durationMs += elapsed;
    if (state === "IN_GAME") return this.play(elapsed, now);
    this.leftMs -= elapsed;
    if (state === "VOTING" && this.everyoneVoted()) this.leftMs = 0;
    if (this.leftMs > 0) return;
    if (state === "ROLE_ASSIGNMENT") this.startPlaying();
    else if (state === "EMERGENCY_MEETING") this.startVoting();
    else if (state === "VOTING") this.finishVoting();
    else if (state === "ELIMINATION") this.resume();
  }

  private startPlaying(): void {
    this.host.enter("IN_GAME");
    this.host.broadcast("MATCH_STARTED", { matchId: this.match.id });
    this.evaluate();
  }

  private play(elapsed: number, now: number): void {
    const { match } = this;
    match.clock += elapsed;
    for (const event of match.sabotage.expire(match.clock)) {
      if (event.critical) this.criticalFailure = true;
      this.announceSabotageEnd(event, 0);
    }
    if (this.evaluate()) return;
    this.closeLockedDoors(now);
    for (const { viewerId, body } of match.discoverBodies()) this.host.send(viewerId, "PLAYER_ELIMINATED", { body, fresh: false });
    this.cameraInMs -= elapsed;
    if (this.cameraInMs <= 0) this.recordCamera();
  }

  private recordCamera(): void {
    const { match } = this;
    this.cameraInMs = CAMERA_EVERY_MS;
    if (match.sabotage.isBroken("network")) return;
    const seen = match.data.map.cameras
      .map((camera) => ({ camera, who: match.living.filter((p) => contains(camera.view, p)).map((p) => p.id) }))
      .filter(({ who }) => who.length > 0);
    const shot = pick(seen, secureRandom);
    if (shot) match.evidence.add("camera", "meeting", match.clock, shot.camera.name, `Camera ${shot.camera.name}: {who}`, shot.who);
  }

  /** Doors in a lockdown close as soon as nobody stands in them. */
  closeLockedDoors(now: number): void {
    for (const objectId of this.match.world.closeLocked(this.match.living, now)) {
      this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "door", objectId, on: false });
    }
  }

  announceSabotageEnd(event: SabotageEvent, repairedBy: number): void {
    const { id, type, target } = event;
    if (type === "lockdown") {
      const doors = this.match.sabotage.doorsOf(event);
      const opened = this.match.world.unlock(doors);
      for (const objectId of doors) this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "lock", objectId, on: false });
      for (const objectId of opened) this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "door", objectId, on: true });
    }
    this.host.broadcast("SABOTAGE_ENDED", { id, type, target, repairedBy });
  }

  // ---- meetings ----

  /** Only possible from IN_GAME, so there is never a second one at the same time. */
  startMeeting(kind: "report" | "button", callerId: number, victimId: number, room: string): void {
    const { match } = this;
    if (this.host.state !== "IN_GAME") throw new RequestError("WRONG_STATE", "The match is not running.");
    match.stats.meetings += 1;
    this.meeting = new Meeting(kind, callerId, victimId, room);
    this.leftMs = match.settings.discussionSeconds * 1000;
    for (const event of match.sabotage.endLockdowns()) this.announceSabotageEnd(event, 0);
    const receivers = match.handOverTasks(true);
    match.clearBodies();
    match.gather();
    this.host.enter("EMERGENCY_MEETING");
    for (const player of match.players.values()) {
      const meeting = this.viewFor(player.id);
      if (meeting) this.host.send(player.id, "MEETING_STARTED", { meeting, players: match.positions, epoch: player.epoch });
    }
    for (const id of [...receivers, callerId]) this.sendPrivateState(id);
  }

  private startVoting(): void {
    if (!this.meeting) return;
    this.meeting.stage = "voting";
    this.leftMs = this.match.settings.votingSeconds * 1000;
    this.host.enter("VOTING");
    this.host.broadcast("VOTING_STARTED", { endsInMs: this.leftMs });
  }

  private everyoneVoted(): boolean {
    const waiting = this.match.living.filter((p) => this.host.isConnected(p.id));
    return waiting.every((p) => this.meeting?.votes.has(p.id));
  }

  private finishVoting(): void {
    const { match, meeting } = this;
    if (!meeting) return;
    const result = meeting.finish(match.settings.anonymousVotes);
    const removed = match.players.get(result.eliminatedId);
    if (removed) {
      removed.alive = false;
      match.stats.votedOut += 1;
    }
    this.leftMs = this.timings.voteResultMs;
    this.host.enter("ELIMINATION");
    this.host.broadcast("VOTING_ENDED", { result, nextInMs: this.leftMs });
    if (removed) this.sendPrivateState(removed.id);
  }

  private resume(): void {
    const { match } = this;
    this.meeting = null;
    match.evidence.closeReport(match.clock);
    if (this.evaluate()) return;
    match.holdHackers();
    this.host.enter("IN_GAME");
    this.host.broadcast("MATCH_RESUMED", { tasks: match.tasks.progress() });
    this.handOverTasks();
    for (const player of match.players.values()) if (!player.left) this.sendPrivateState(player.id);
  }

  handOverTasks(): void {
    for (const id of this.match.handOverTasks(false)) this.sendPrivateState(id);
  }

  private sendPrivateState(id: number): void {
    const you = this.match.privateState(id);
    if (you) this.host.send(id, "PRIVATE_STATE", { you });
  }

  private openMeeting(): Meeting {
    if (!this.meeting) throw new RequestError("WRONG_STATE", "There is no meeting.");
    return this.meeting;
  }

  vote(id: number, targetId: number): void {
    this.openMeeting().castVote(id, targetId, (playerId) => this.match.isAlive(playerId));
    this.host.broadcast("VOTE_CAST", { playerId: id });
  }

  /** The living and the eliminated each have their own conversation. The living never hear the other. */
  chat(id: number, rawText: string, now: number): void {
    const meeting = this.openMeeting();
    const text = cleanChat(rawText);
    if (text === "") return;
    if (now < (this.chatReadyAt.get(id) ?? 0)) throw new RequestError("RATE_LIMITED", "Slow down a little.");
    this.chatReadyAt.set(id, now + CHAT_EVERY_MS);
    const line = meeting.say(id, text, !this.match.isAlive(id));
    for (const player of this.match.players.values()) {
      if (!line.ghost || !player.alive) this.host.send(player.id, "CHAT_MESSAGE", { line });
    }
  }

  present(id: number, entryId: number): void {
    const { match } = this;
    const meeting = this.openMeeting();
    if (meeting.stage === "result") throw new RequestError("WRONG_STATE", "The vote is over.");
    if (!match.isAlive(id)) throw new RequestError("NOT_ALIVE", "Eliminated players cannot do that.");
    if (meeting.presented.filter((p) => p.playerId === id).length >= PRESENT_LIMIT) throw new RequestError("NOT_AVAILABLE", `You can present ${PRESENT_LIMIT} records per meeting.`);
    const entry = match.evidence.presentable(entryId, id, match.clock, match.sabotage.isBroken("database"));
    meeting.present(id, entry);
    this.host.broadcast("EVIDENCE_PRESENTED", { playerId: id, entry });
  }

  /** The meeting as one player may see it. */
  viewFor(id: number): MeetingView | null {
    const { match, meeting } = this;
    if (!meeting) return null;
    const { kind, callerId, victimId, room, stage, chat, presented, result } = meeting;
    const alive = match.isAlive(id);
    return {
      kind, callerId, victimId, room, stage, presented, result,
      endsInMs: Math.max(0, this.leftMs),
      players: [...match.players.values()].map((p) => ({ id: p.id, nickname: p.nickname, look: p.look, alive: p.alive, voted: meeting.votes.has(p.id) })),
      yourVote: meeting.votes.get(id) ?? null,
      chat: chat.filter((line) => !line.ghost || !alive),
      evidence: match.evidence.reportFor(id, match.clock, match.sabotage.isBroken("database")),
    };
  }

  snapshotFor(id: number): MatchSnapshot {
    return { ...this.match.snapshotFor(id, this.host.state), meeting: this.viewFor(id) };
  }

  // ---- leaving and the end ----

  playerLeft(id: number): void {
    this.match.leave(id);
    this.chatReadyAt.delete(id);
    this.meeting?.forget(id);
    this.evaluate();
    if (this.host.state === "IN_GAME") this.handOverTasks();
  }

  /** Ends the match if somebody has won. The result of a vote is always shown first. */
  evaluate(): boolean {
    const { state } = this.host;
    if (state === "GAME_OVER") return true;
    if (state === "STARTING" || state === "LOBBY" || (state === "ELIMINATION" && this.meeting)) return false;
    const players = [...this.match.players.values()].flatMap(({ role, alive }) => (role ? [{ role, alive }] : []));
    const outcome = evaluate({ players, tasksDone: this.match.tasks.isFinished, criticalFailure: this.criticalFailure });
    if (outcome) this.end(outcome);
    return outcome !== null;
  }

  end(outcome: Outcome): void {
    this.outcome = outcome;
    this.meeting = null;
    this.leftMs = this.timings.resultsMs;
    this.host.enter("GAME_OVER");
    const result = this.result();
    if (result) this.host.broadcast("MATCH_ENDED", result);
  }

  /** The room goes back to its lobby. */
  get isOver(): boolean {
    return this.host.state === "GAME_OVER" && this.leftMs <= 0;
  }

  /** Null until the match is over, so roles cannot get out early. */
  result(): MatchResult | null {
    const { match, outcome } = this;
    if (!outcome) return null;
    return {
      matchId: match.id,
      ...outcome,
      durationMs: Math.round(match.durationMs),
      returnToLobbyMs: Math.max(0, this.leftMs),
      tasks: match.tasks.progress(),
      stats: match.stats,
      players: [...match.players.values()].flatMap(({ id, nickname, look, role, alive, left, tasksDone, repairs, eliminations }) =>
        role ? [{ id, nickname, look, role, alive, left, tasksDone, repairs, eliminations }] : []),
    };
  }

  /** Lets time pass at once. Only tests use this. */
  fastForward(ms: number, now: number): void {
    this.advance(ms, now);
  }

  store(): StoredFlow {
    return { leftMs: this.leftMs, meeting: this.meeting?.store() ?? null, outcome: this.outcome, cameraInMs: this.cameraInMs };
  }

  restore(stored: StoredFlow): void {
    this.leftMs = stored.leftMs;
    this.meeting = stored.meeting ? Meeting.restore(stored.meeting) : null;
    this.outcome = stored.outcome;
    this.cameraInMs = stored.cameraInMs;
  }
}
