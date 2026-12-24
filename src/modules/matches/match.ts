import { randomUUID } from "node:crypto";
import type { LogEntry, MatchSnapshot, MoveSample } from "../../networking/protocol.js";
import { RequestError } from "../../shared/errors.js";
import { applyMove, newMover, type Mover, type MoveVerdict } from "./movement-validator.js";
import type { OfficeMap, Point } from "./office-map.js";
import { WorldState, type WorldSnapshot } from "./world-state.js";

interface MatchPlayer extends Mover {
  id: number;
  nickname: string;
  /** Goes up with every correction. Reports made before the client saw it are ignored. */
  epoch: number;
  loaded: boolean;
  regionId: string;
  corrections: number;
}

export interface StoredMatch {
  id: string;
  startedAgoMs: number;
  players: { id: number; nickname: string; x: number; y: number; alive: boolean }[];
  world: WorldSnapshot;
}

export type InteractionResult =
  | { kind: "nothing" }
  | { kind: "door" | "light"; objectId: string; on: boolean }
  | { kind: "panel"; use: string; entries?: LogEntry[] };

export type MoveOutcome = { kind: "accepted" | "ignored" } | { kind: "corrected"; x: number; y: number; epoch: number; verdict: MoveVerdict };

/** The authoritative state of one running match. Knows nothing about rooms, sockets or hosts. */
export class Match {
  readonly players = new Map<number, MatchPlayer>();
  private readonly world: WorldState;
  private pending: MoveSample[] = [];

  constructor(
    private readonly map: OfficeMap,
    now: number,
    readonly id: string = randomUUID(),
    public startedAt: number = now,
  ) {
    this.world = new WorldState(map);
  }

  static create(map: OfficeMap, members: { id: number; nickname: string }[], now: number): Match {
    const match = new Match(map, now);
    members.forEach((member, index) => {
      const spawn = map.spawns[index];
      if (!spawn) throw new Error("The map has fewer spawn points than players");
      match.add(member.id, member.nickname, spawn, now);
    });
    return match;
  }

  static restore(map: OfficeMap, data: StoredMatch, now: number): Match {
    const match = new Match(map, now, data.id, now - data.startedAgoMs);
    match.world.restore(data.world);
    for (const p of data.players) match.add(p.id, p.nickname, p, now).alive = p.alive;
    return match;
  }

  store(now: number): StoredMatch {
    return {
      id: this.id,
      startedAgoMs: now - this.startedAt,
      players: [...this.players.values()].map(({ id, nickname, x, y, alive }) => ({ id, nickname, x, y, alive })),
      world: this.world.snapshot(),
    };
  }

  private add(id: number, nickname: string, at: Point, now: number): MatchPlayer {
    const player: MatchPlayer = { ...newMover(at, now), id, nickname, epoch: 0, loaded: false, regionId: this.map.regionAt(at)?.id ?? "", corrections: 0 };
    this.players.set(id, player);
    return player;
  }

  remove(id: number): void {
    this.players.delete(id);
    this.pending = this.pending.filter((sample) => sample[0] !== id);
  }

  /** What one player needs to build or rebuild the match on their screen. */
  snapshotFor(id: number, running: boolean): MatchSnapshot {
    return {
      matchId: this.id,
      mapId: this.map.id,
      role: "TEST_DEVELOPER",
      epoch: this.players.get(id)?.epoch ?? 0,
      running,
      players: [...this.players.values()].map(({ id: playerId, x, y }) => ({ id: playerId, x, y })),
      ...this.world.snapshot(),
    };
  }

  /** The player has a new connection or a new scene, so their old tick count means nothing. */
  resync(id: number): void {
    const player = this.players.get(id);
    if (!player) return;
    player.epoch += 1;
    player.lastTick = -1;
    player.loaded = false;
  }

  markLoaded(id: number): void {
    const player = this.players.get(id);
    if (player) player.loaded = true;
  }

  move(id: number, report: { tick: number; epoch: number; x: number; y: number }, now: number): MoveOutcome {
    const player = this.players.get(id);
    if (!player || report.epoch !== player.epoch) return { kind: "ignored" };
    const verdict = applyMove(player, report, now, this.map, this.world.solidDoors(now));
    if (verdict === "stale") return { kind: "ignored" };
    if (verdict !== "ok") {
      player.epoch += 1;
      player.corrections += 1;
      return { kind: "corrected", x: player.x, y: player.y, epoch: player.epoch, verdict };
    }
    this.pending.push([id, report.tick, round(player.x), round(player.y)]);
    this.trackRegion(player, now);
    return { kind: "accepted" };
  }

  private trackRegion(player: MatchPlayer, now: number): void {
    const region = this.map.regionAt(player);
    if (!region || region.id === player.regionId) return;
    player.regionId = region.id;
    if (this.map.badgeRooms.has(region.id)) this.world.recordEntry(player.nickname, region.name, now);
  }

  drainMoves(): MoveSample[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  interact(id: number, objectId: string, now: number): InteractionResult {
    const player = this.players.get(id);
    const object = this.map.objects.get(objectId);
    if (!player?.alive || !object) throw new RequestError("NOT_AVAILABLE", "That does not exist.");
    if (!this.map.inReach(object, player)) throw new RequestError("TOO_FAR", "Too far away.");
    switch (object.use) {
      case "door": {
        const open = this.world.toggleDoor(object, this.players.values(), now);
        return open === null ? { kind: "nothing" } : { kind: "door", objectId, on: open };
      }
      case "light":
        return { kind: "light", objectId: object.controls, on: this.world.toggleLight(object.controls) };
      case "access_log":
        return { kind: "panel", use: object.use, entries: this.world.readLog(now) };
      case "note":
      case "cctv":
        return { kind: "panel", use: object.use };
      default:
        throw new RequestError("NOT_AVAILABLE", "Meetings are not part of online matches yet.");
    }
  }
}

const round = (value: number): number => Math.round(value * 100) / 100;
