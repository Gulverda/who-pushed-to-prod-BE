import { readFileSync } from "node:fs";

/** Read-only view of the same map file the client uses. Mirrors scripts/map/map_data.gd. */

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Region {
  id: string;
  name: string;
  cells: Rect;
}

/** A security camera and the part of the map its picture shows. */
export interface Camera {
  name: string;
  view: Rect;
}

export interface Door {
  id: string;
  /** The strip that is solid while the door is closed. */
  collider: Rect;
}

export interface MapObject {
  id: string;
  use: string;
  /** Kind of terminal, such as "dev_computer", or "". */
  station: string;
  area: Rect;
  roomId: string;
  /** For light switches: the room they control. */
  controls: string;
}

type Quad = [number, number, number, number];
interface RawMap {
  id: string;
  cell: number;
  size: [number, number];
  rooms: { id: string; name: string; rect: Quad }[];
  corridors: { id: string; name: string; rect: Quad }[];
  passages: Quad[];
  doors: { id: string; rect: Quad; facing: "front" | "side" }[];
  props: { kind: string; at: [number, number]; id?: string; use?: string; station?: string; room?: string }[];
  spawns: [number, number][];
  cameras: { name: string; at: [number, number] }[];
  badge_rooms: string[];
}
type RawCatalog = Record<string, { size: [number, number] | null }>;

/** Actor.tscn: a circle of radius 12 whose centre is 3 px above the feet. */
const BODY_CENTER_Y = -3;
/** Smaller than the real 12 px, because a straight line between two reports cuts corners slightly. */
const BODY_RADIUS = 9;
const SWEEP_STEP = 4;
/** scripts/gameplay/interactable.gd, plus a little for movement that is still on its way. */
const REACH = 62 + 8;
/** scripts/ui/cctv_panel.gd: a 960 x 540 picture at zoom 1.05, rounded up. */
const CAMERA_VIEW = { w: 930, h: 530 };

export const contains = (r: Rect, p: Point): boolean => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;

function circleHits(r: Rect, p: Point, radius: number): boolean {
  const dx = p.x - Math.min(Math.max(p.x, r.x), r.x + r.w);
  const dy = p.y - Math.min(Math.max(p.y, r.y), r.y + r.h);
  return dx * dx + dy * dy < radius * radius;
}

export class OfficeMap {
  readonly id: string;
  readonly spawns: Point[];
  readonly doors = new Map<string, Door>();
  readonly objects = new Map<string, MapObject>();
  readonly badgeRooms: ReadonlySet<string>;
  readonly rooms: Region[];
  readonly cameras: Camera[];
  private readonly regions: Region[];
  private readonly cell: number;
  private readonly width: number;
  private readonly height: number;
  private readonly floor: Uint8Array;
  private readonly furniture: Rect[] = [];

  constructor(raw: RawMap, catalog: RawCatalog) {
    this.id = raw.id;
    this.cell = raw.cell;
    [this.width, this.height] = raw.size;
    this.floor = new Uint8Array(this.width * this.height);
    this.badgeRooms = new Set(raw.badge_rooms);
    this.spawns = raw.spawns.map((at) => this.point(at));
    this.cameras = raw.cameras.map(({ name, at }) => {
      const { x, y } = this.point(at);
      return { name, view: { x: x - CAMERA_VIEW.w / 2, y: y - CAMERA_VIEW.h / 2, ...CAMERA_VIEW } };
    });
    const region = (entry: { id: string; name: string; rect: Quad }): Region => ({ id: entry.id, name: entry.name, cells: this.rect(entry.rect) });
    this.rooms = raw.rooms.map(region);
    this.regions = [...this.rooms, ...raw.corridors.map(region)];
    for (const quad of [...raw.rooms.map((r) => r.rect), ...raw.corridors.map((c) => c.rect), ...raw.passages, ...raw.doors.map((d) => d.rect)]) {
      this.carve(quad);
    }
    for (const door of raw.doors) this.addDoor(door);
    for (const prop of raw.props) this.addProp(prop, catalog);
  }

  static load(folder: URL): OfficeMap {
    const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, folder), "utf8"));
    return new OfficeMap(read("hq_office.json") as RawMap, read("prop_catalog.json") as RawCatalog);
  }

  private point([x, y]: [number, number]): Point {
    return { x: x * this.cell, y: y * this.cell };
  }

  private rect([x, y, w, h]: Quad): Rect {
    return { x: x * this.cell, y: y * this.cell, w: w * this.cell, h: h * this.cell };
  }

  private carve([x, y, w, h]: Quad): void {
    for (let row = y; row < y + h; row++) this.floor.fill(1, row * this.width + x, row * this.width + x + w);
  }

  private addDoor(raw: RawMap["doors"][number]): void {
    const r = this.rect(raw.rect);
    const side = raw.facing === "side";
    // The same strips MapDoor builds: 14 px thick, in the wall line or along the bottom edge.
    const collider = side ? { x: r.x + r.w / 2 - 7, y: r.y, w: 14, h: r.h } : { x: r.x, y: r.y + r.h - 16, w: r.w, h: 14 };
    this.doors.set(raw.id, { id: raw.id, collider });
    const area = side ? { x: r.x - 0, y: r.y + 24, w: r.w, h: r.h - 48 } : { x: r.x + 24, y: r.y, w: r.w - 48, h: r.h };
    this.objects.set(raw.id, { id: raw.id, use: "door", station: "", area, roomId: "", controls: "" });
  }

  private addProp(prop: RawMap["props"][number], catalog: RawCatalog): void {
    const at = this.point(prop.at);
    const size = catalog[prop.kind]?.size ?? null;
    const foot = size ? { x: at.x - size[0] / 2, y: at.y - size[1], w: size[0], h: size[1] } : null;
    if (foot) this.furniture.push(foot);
    if (!prop.id || !prop.use) return;
    const area = foot ?? { x: at.x - 12, y: at.y - 4, w: 24, h: 6 };
    const roomId = this.regionAt({ x: area.x + area.w / 2, y: area.y + area.h / 2 + 4 })?.id ?? "";
    this.objects.set(prop.id, { id: prop.id, use: prop.use, station: prop.station ?? "", area, roomId, controls: prop.room ?? "" });
  }

  /** Room or corridor under a point, or null in doorways and walls. */
  regionAt(p: Point): Region | null {
    return this.regions.find((region) => contains(region.cells, p)) ?? null;
  }

  roomName(id: string): string {
    return this.regions.find((region) => region.id === id)?.name ?? "";
  }

  /** A readable place for messages, also in doorways, which belong to no room. */
  placeName(p: Point): string {
    return this.regionAt(p)?.name ?? "a doorway";
  }

  isFloor(p: Point): boolean {
    const x = Math.floor(p.x / this.cell);
    const y = Math.floor(p.y / this.cell);
    return x >= 0 && y >= 0 && x < this.width && y < this.height && this.floor[y * this.width + x] === 1;
  }

  /** True when a character standing here would be inside a wall, furniture or one of the closed doors. */
  isBlocked(feet: Point, closedDoors: Iterable<Rect>): boolean {
    const c = { x: feet.x, y: feet.y + BODY_CENTER_Y };
    if (!this.isFloor(c)) return true;
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col++) {
        const wall = { x: (Math.floor(c.x / this.cell) + col) * this.cell, y: (Math.floor(c.y / this.cell) + row) * this.cell, w: this.cell, h: this.cell };
        if (!this.isFloor(wall) && circleHits(wall, c, BODY_RADIUS)) return true;
      }
    }
    if (this.furniture.some((r) => circleHits(r, c, BODY_RADIUS))) return true;
    for (const door of closedDoors) if (circleHits(door, c, BODY_RADIUS)) return true;
    return false;
  }

  /** Walks the straight line in small steps, so nobody can jump over a wall. */
  isPathBlocked(from: Point, to: Point, closedDoors: Iterable<Rect>): boolean {
    const doors = [...closedDoors];
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / SWEEP_STEP));
    for (let i = 1; i <= steps; i++) {
      const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
      if (this.isBlocked(p, doors)) return true;
    }
    return false;
  }

  /** True when no wall and no closed door is between two people. Furniture does not block the view. */
  canSee(from: Point, to: Point, closedDoors: readonly Rect[]): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / SWEEP_STEP));
    for (let i = 0; i <= steps; i++) {
      const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps + BODY_CENTER_Y };
      if (!this.isFloor(p) || closedDoors.some((door) => contains(door, p))) return false;
    }
    return true;
  }

  /** Close enough, and in the same room: walls are thinner than arm's length. */
  inReach(object: MapObject, p: Point): boolean {
    if (!circleHits(object.area, p, REACH)) return false;
    return object.use === "door" || this.regionAt(p)?.id === object.roomId;
  }
}
