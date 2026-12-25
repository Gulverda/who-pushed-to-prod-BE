import type { ClientPayload } from "../../networking/protocol.js";
import { RequestError } from "../../shared/errors.js";
import { KILL_RANGES, REPORT_RANGE } from "../../shared/match-settings.js";
import { pick, secureRandom, shuffled } from "../../utils/random.js";
import type { MatchFlow } from "./match-flow.js";
import type { MatchHost } from "./match-host.js";
import type { Match, MatchPlayer } from "./match.js";
import type { MapObject, Point } from "./office-map.js";
import type { SabotageEvent } from "./sabotage-board.js";

/** The victim keeps moving while a request travels, so the server is a little more generous. */
const RANGE_SLACK = 24;
const WITNESS_RANGE = 420;
const WRONG_ANSWER_WAIT_MS = 400;

/** What players may do while the match runs. Checks every request, then tells whoever may know. */
export class MatchActions {
  constructor(
    private readonly match: Match,
    private readonly flow: MatchFlow,
    private readonly host: MatchHost,
  ) {}

  // ---- checks ----

  /** A living player in a running match. Everything here needs at least that. */
  private actor(id: number): MatchPlayer {
    if (this.host.state !== "IN_GAME") throw new RequestError("WRONG_STATE", "The match is not running.");
    const player = this.match.players.get(id);
    if (!player?.alive) throw new RequestError("NOT_ALIVE", "Eliminated players cannot do that.");
    return player;
  }

  private hacker(id: number): MatchPlayer {
    const player = this.actor(id);
    if (player.role !== "hacker") throw new RequestError("NOT_ALLOWED", "You cannot do that.");
    return player;
  }

  private isClose(a: Point, b: Point, range: number, now: number): boolean {
    return Math.hypot(a.x - b.x, a.y - b.y) <= range && this.match.data.map.canSee(a, b, this.match.world.solidDoors(now));
  }

  private sendPrivateState(id: number): void {
    const you = this.match.privateState(id);
    if (you) this.host.send(id, "PRIVATE_STATE", { you });
  }

  /** Ability cooldowns belong to the team. */
  private refreshHackers(): void {
    for (const player of this.match.players.values()) if (player.role === "hacker" && !player.left) this.sendPrivateState(player.id);
  }

  // ---- objects and tasks ----

  interact(id: number, objectId: string, replyTo: number, now: number): void {
    const player = this.actor(id);
    const { map } = this.match.data;
    const object = map.objects.get(objectId);
    if (!object) throw new RequestError("NOT_AVAILABLE", "That does not exist.");
    if (!map.inReach(object, player)) throw new RequestError("TOO_FAR", "Too far away.");
    player.watchingCameras = false;
    if (object.use === "door") return this.useDoor(player, object, now);
    if (object.use === "light") return this.useLight(player, object);
    if (object.use === "meeting") return this.pressButton(player);
    this.useTerminal(player, object, replyTo);
  }

  private useDoor(player: MatchPlayer, door: MapObject, now: number): void {
    const open = this.match.world.toggleDoor(door, this.match.living, now);
    if (open === null) return;
    this.host.broadcast("PLAYER_INTERACTED", { playerId: player.id, objectId: door.id }, player.id);
    this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "door", objectId: door.id, on: open });
  }

  private useLight(player: MatchPlayer, light: MapObject): void {
    const on = this.match.world.toggleLight(light.controls);
    this.host.broadcast("PLAYER_INTERACTED", { playerId: player.id, objectId: light.id }, player.id);
    this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "light", objectId: light.controls, on });
  }

  private pressButton(player: MatchPlayer): void {
    const { match } = this;
    if (match.sabotage.hasCritical) throw new RequestError("NOT_AVAILABLE", "Repair the servers first!");
    if (player.meetingsLeft <= 0) throw new RequestError("NOT_AVAILABLE", "You have no emergency meetings left.");
    const wait = match.buttonReadyAt - match.clock;
    if (wait > 0) throw new RequestError("ON_COOLDOWN", `The button works again in ${Math.ceil(wait / 1000)} s.`);
    player.meetingsLeft -= 1;
    this.flow.startMeeting("button", player.id, 0, "Meeting Room");
  }

  /** In order: repair what is broken here, refuse if it is offline, open the player's task, or just look. */
  private useTerminal(player: MatchPlayer, object: MapObject, replyTo: number): void {
    const { match } = this;
    const { map } = match.data;
    const room = map.roomName(object.roomId);
    const repair = match.sabotage.openRepair(player.id, object.station, object.id, room);
    if (!repair) {
      const offline = match.sabotage.offlineReason(object.station);
      if (offline !== "") throw new RequestError("NOT_AVAILABLE", offline);
      if (object.use === "cctv" && match.sabotage.isBroken("network")) throw new RequestError("NOT_AVAILABLE", "The cameras are offline.");
    }
    const job = repair ?? match.tasks.openAt(player.id, object.id);
    // The same trace for work, repairs and snooping around. It says who was here, not why.
    if (object.station !== "") match.evidence.add("computer", "meeting", match.clock, room, `{who} used a terminal in the ${room}`, [player.id]);
    this.host.broadcast("PLAYER_INTERACTED", { playerId: player.id, objectId: object.id }, player.id);
    if (job) {
      player.openTask = { taskId: job.task.id, objectId: object.id };
      this.host.send(player.id, "INTERACTION_GRANTED", { objectId: object.id, use: "task", ...job }, replyTo);
      return;
    }
    player.watchingCameras = object.use === "cctv";
    const entries = object.use === "access_log" ? match.evidence.accessLog(match.clock, match.sabotage.isBroken("database")) : null;
    this.host.send(player.id, "INTERACTION_GRANTED", { objectId: object.id, use: object.use, ...(entries && { entries }) }, replyTo);
  }

  stopWatching(id: number): void {
    const player = this.match.players.get(id);
    if (player) player.watchingCameras = false;
  }

  submitTask(id: number, { taskId, answer }: ClientPayload<"SUBMIT_TASK">, replyTo: number, now: number): void {
    const { match } = this;
    const player = this.actor(id);
    const object = match.data.map.objects.get(player.openTask?.objectId ?? "");
    if (!object || player.openTask?.taskId !== taskId) throw new RequestError("NOT_AVAILABLE", "That task is not open.");
    if (!match.data.map.inReach(object, player)) throw new RequestError("TOO_FAR", "You walked away from the terminal.");
    if (now < player.answerReadyAt) throw new RequestError("RATE_LIMITED", "One moment.");
    const isRepair = match.sabotage.isRepair(taskId);
    if (!isRepair) {
      const offline = match.sabotage.offlineReason(object.station);
      if (offline !== "") throw new RequestError("NOT_AVAILABLE", offline);
      if (match.sabotage.isBroken("cicd") && object.station === "cicd_terminal") throw new RequestError("NOT_AVAILABLE", "The pipeline is broken. Restore it first.");
    }
    const repair = isRepair ? match.sabotage.submitRepair(id, taskId, object.station, answer) : null;
    const { verdict, summary } = repair ? { verdict: repair.verdict, summary: null } : match.tasks.submit(id, taskId, answer);
    if (verdict.status === "wrong") player.answerReadyAt = now + WRONG_ANSWER_WAIT_MS;
    this.host.send(id, "TASK_JUDGED", { taskId, verdict, task: summary }, replyTo);
    if (verdict.status !== "done") return;
    player.openTask = null;
    if (repair?.repaired) this.repaired(player, repair.repaired);
    else this.finishedTask(player, summary?.kind ?? "", match.data.map.roomName(object.roomId));
  }

  private finishedTask(player: MatchPlayer, kind: string, room: string): void {
    const { match } = this;
    player.tasksDone += 1;
    if (kind === "pipeline") match.evidence.add("deploy", "meeting", match.clock, room, `A deployment went out from the ${room}`);
    this.sendPrivateState(player.id);
    this.host.broadcast("TASK_PROGRESS", { tasks: match.tasks.progress() });
    if (this.flow.evaluate()) return;
    this.flow.handOverTasks();
  }

  private repaired(player: MatchPlayer, event: SabotageEvent): void {
    const { match } = this;
    player.repairs += 1;
    match.stats.repairs += 1;
    match.sabotage.shortenCooldown(event, match.clock);
    match.evidence.add("sabotage", "meeting", match.clock, "", `{who} repaired: ${this.nameOf(event)}`, [player.id]);
    this.flow.announceSabotageEnd(event, player.id);
    this.refreshHackers();
    this.flow.evaluate();
  }

  // ---- bodies ----

  report(id: number, bodyId: number, now: number): void {
    const player = this.actor(id);
    const body = this.match.bodies.find((b) => b.bodyId === bodyId);
    // Same answer for a body that never existed, so ids cannot be used to look for bodies.
    if (!body || !this.isClose(player, body, REPORT_RANGE, now)) throw new RequestError("TOO_FAR", "There is nothing to report here.");
    this.flow.startMeeting("report", player.id, body.playerId, this.match.data.map.placeName(body));
  }

  // ---- Hacker tools ----

  /** Checks go from what the Hacker knows to what the server knows, so a refusal gives nothing away. */
  eliminate(id: number, targetId: number, now: number): void {
    const { match } = this;
    const hacker = this.hacker(id);
    const wait = hacker.killReadyAt - match.clock;
    if (wait > 0) throw new RequestError("ON_COOLDOWN", `Ready again in ${Math.ceil(wait / 1000)} s.`);
    const target = match.players.get(targetId);
    if (!target || target.role === "hacker") throw new RequestError("INVALID_TARGET", "You cannot target that player.");
    if (!this.isClose(hacker, target, KILL_RANGES[match.settings.killRange] + RANGE_SLACK, now)) throw new RequestError("TOO_FAR", "Get closer first.");
    if (!target.alive) throw new RequestError("INVALID_TARGET", "That player is already out.");

    target.alive = false;
    target.openTask = null;
    hacker.killReadyAt = match.clock + match.settings.killCooldown * 1000;
    hacker.eliminations += 1;
    match.stats.eliminations += 1;
    const body = match.addBody(target);
    for (const seen of match.discoverBodies()) this.host.send(seen.viewerId, "PLAYER_ELIMINATED", { body: seen.body, fresh: seen.body.bodyId === body.bodyId });
    this.sendPrivateState(target.id);
    this.sendPrivateState(hacker.id);
    this.noteWitnesses(body, now);
    this.flow.evaluate();
  }

  /** Everyone close by remembers who else was there. The record never says who did it. */
  private noteWitnesses(body: Point & { nickname: string }, now: number): void {
    const { match } = this;
    const near = match.living.filter((p) => this.isClose(p, body, WITNESS_RANGE, now));
    const place = match.data.map.placeName(body);
    const record = near.length >= 3
      ? match.evidence.add("witness", "nearby", match.clock, place, `${body.nickname} went down in ${place}. Close by were {who}`, shuffled(near, secureRandom).map((p) => p.id), near.map((p) => p.id))
      : match.evidence.add("witness", "nearby", match.clock, place, `${body.nickname} went down in ${place}. There were no other witnesses`, [], near.map((p) => p.id));
    for (const { id } of near) this.host.send(id, "EVIDENCE_NOTED", { entry: match.noteFor(record) });
  }

  useAbility(id: number, { ability, target }: ClientPayload<"USE_ABILITY">, now: number): void {
    const { match } = this;
    const hacker = this.hacker(id);
    const event = match.sabotage.start(ability, target, id, match.clock);
    match.stats.sabotages += 1;
    match.evidence.add("sabotage", "meeting", match.clock, "", `${this.nameOf(event)} failed. The command came from ${this.possibleOrigins(hacker)}`);
    this.host.broadcast("SABOTAGE_STARTED", { sabotage: match.sabotage.toPublic(event, match.clock) });
    if (event.type === "lockdown") {
      const doors = match.sabotage.doorsOf(event);
      match.world.lock(doors);
      for (const objectId of doors) this.host.broadcast("WORLD_OBJECT_CHANGED", { kind: "lock", objectId, on: true });
      this.flow.closeLockedDoors(now);
    }
    this.refreshHackers();
  }

  private nameOf(event: SabotageEvent): string {
    const { systems, lockdowns } = this.match.data;
    if (event.type === "lockdown") return `Door control (${lockdowns.find((l) => l.id === event.target)?.name ?? ""})`;
    return systems.find((s) => s.id === event.target)?.name ?? "";
  }

  /** The real place and a wrong one, in random order. */
  private possibleOrigins(hacker: MatchPlayer): string {
    const { map } = this.match.data;
    const real = map.placeName(hacker);
    const decoy = pick(map.rooms.filter((r) => r.name !== real), secureRandom)?.name ?? "";
    return shuffled([real, decoy], secureRandom).join(" or ");
  }

  openLogs(id: number, replyTo: number): void {
    this.hacker(id);
    this.host.send(id, "LOGS_OPENED", { entries: this.match.evidence.editable(this.match.clock) }, replyTo);
  }

  tamperLog(id: number, { entryId, blameId }: ClientPayload<"TAMPER_LOG">): void {
    const { match } = this;
    this.hacker(id);
    match.sabotage.requireReady("logs", match.clock);
    if (blameId !== 0 && !match.players.has(blameId)) throw new RequestError("INVALID_TARGET", "That player is not in the match.");
    match.evidence.tamper(entryId, blameId);
    match.sabotage.useLogs(match.clock);
    this.host.send(id, "LOGS_OPENED", { entries: match.evidence.editable(match.clock) });
    this.refreshHackers();
  }
}
