import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { DATA_FOLDER } from "../src/app.js";
import { loadConfig } from "../src/config/config.js";
import { applyMove, newMover } from "../src/modules/matches/movement-validator.js";
import { OfficeMap } from "../src/modules/matches/office-map.js";
import { cleanLook, cleanNickname, freeColor, uniqueNickname } from "../src/modules/players/identity.js";
import { normalizeCode, randomCode, uniqueCode } from "../src/modules/rooms/room-code.js";
import { canChange } from "../src/modules/rooms/room-lifecycle.js";
import { decode, PROTOCOL_VERSION } from "../src/networking/protocol.js";
import type { RoomState } from "../src/shared/room-types.js";
import { TokenBucket } from "../src/utils/token-bucket.js";
import { must } from "./helpers.js";

const map = OfficeMap.load(DATA_FOLDER);
const spawn = must(map.spawns[0]);

test("the server's data is the same as the game's", { skip: !existsSync(new URL("../../resources/maps/", DATA_FOLDER)) && "no Godot project here" }, () => {
  for (const file of ["maps/hq_office.json", "maps/prop_catalog.json", "tasks/tasks.json", "tasks/bug_snippets.json", "tasks/database_tables.json", "configuration/sabotage.json"]) {
    assert.equal(readFileSync(new URL(must(file.split("/")[1]), DATA_FOLDER), "utf8"), readFileSync(new URL(`../../resources/${file}`, DATA_FOLDER), "utf8"), "run npm run sync-map");
  }
});

test("the look rules match the game's roster", { skip: !existsSync(new URL("../../resources/characters/", DATA_FOLDER)) && "no Godot project here" }, () => {
  const roster = JSON.parse(readFileSync(new URL("../../resources/characters/roster.json", DATA_FOLDER), "utf8")) as { developers: { id: string }[]; colors: unknown[]; accessories: { id: string }[] };
  for (const { id } of roster.developers) assert.equal(cleanLook({ developer: id, color: 0, accessory: "none" }).developer, id);
  for (const { id } of roster.accessories) assert.equal(cleanLook({ developer: "pixel", color: 0, accessory: id }).accessory, id);
  assert.equal(cleanLook({ developer: "../x", color: 63, accessory: "?" }).color, roster.colors.length - 1);
});

test("spawn points are free, apart from each other and enough for ten", () => {
  assert.equal(map.spawns.length, 10);
  for (const [i, a] of map.spawns.entries()) {
    assert.equal(map.isBlocked(a, []), false, `spawn ${i}`);
    for (const b of map.spawns.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 40);
  }
});

test("room codes are readable, unique and forgiving to type", () => {
  const codes = new Set(Array.from({ length: 500 }, randomCode));
  assert.ok(codes.size > 495);
  for (const code of codes) assert.match(code, /^[2-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(normalizeCode(" ab-2 cd "), "AB2CD");
  assert.equal(normalizeCode("AB2C"), "");
  assert.equal(normalizeCode("AB0CD"), "");
  let calls = 0;
  uniqueCode(() => ++calls < 5);
  assert.equal(calls, 5, "tries again while the code is taken");
});

test("nicknames are cleaned and made unique", () => {
  assert.equal(cleanNickname("  a b<b>[url]  "), "a_bburl");
  assert.equal(cleanNickname("ლუკა"), "ლუკა");
  assert.equal(cleanNickname("<>"), "new_hire");
  assert.equal(cleanNickname("x".repeat(50)).length, 14);
  assert.equal(uniqueNickname("Luka", ["luka", "Luka_2"]), "Luka_3");
  assert.equal(uniqueNickname("abcdefghijklmn", ["abcdefghijklmn"]), "abcdefghijkl_2");
  assert.equal(freeColor(9, [9, 0]), 1);
});

test("only the listed room changes are legal", () => {
  const states: RoomState[] = ["WAITING_FOR_PLAYERS", "LOBBY", "STARTING", "ROLE_ASSIGNMENT", "IN_GAME", "EMERGENCY_MEETING", "VOTING", "ELIMINATION", "GAME_OVER"];
  const legal = states.flatMap((a) => states.filter((b) => canChange(a, b)).map((b) => `${a}>${b}`));
  assert.deepEqual(legal, [
    "WAITING_FOR_PLAYERS>LOBBY", "LOBBY>WAITING_FOR_PLAYERS", "LOBBY>STARTING", "STARTING>LOBBY", "STARTING>ROLE_ASSIGNMENT",
    "ROLE_ASSIGNMENT>IN_GAME", "ROLE_ASSIGNMENT>GAME_OVER", "IN_GAME>EMERGENCY_MEETING", "IN_GAME>GAME_OVER",
    "EMERGENCY_MEETING>VOTING", "EMERGENCY_MEETING>GAME_OVER", "VOTING>ELIMINATION", "VOTING>GAME_OVER",
    "ELIMINATION>IN_GAME", "ELIMINATION>GAME_OVER", "GAME_OVER>LOBBY",
  ]);
});

test("messages are checked strictly", () => {
  const v = PROTOCOL_VERSION;
  const good = decode(JSON.stringify({ v, type: "JOIN_ROOM", id: 3, payload: { code: "ABCDE" } }));
  assert.ok(good.ok);
  const bad: unknown[] = [
    "text", 5, null, [], {}, { v }, { v, type: "JOIN_ROOM" }, { v, type: "constructor", payload: {} }, { v, type: "__proto__", payload: {} },
    { v, type: "JOIN_ROOM", payload: { code: 5 } }, { v, type: "JOIN_ROOM", payload: { code: "A", playerId: 1 } }, { v, type: "START_MATCH", payload: { force: true } },
    { v, type: "PLAYER_MOVEMENT", payload: { tick: 1.5, epoch: 0, x: 0, y: 0 } }, { v, type: "PLAYER_MOVEMENT", payload: { tick: 1, epoch: 0, x: "NaN", y: 0 } },
    { v, type: "PLAYER_MOVEMENT", payload: { tick: 1, epoch: 0, x: 1e300, y: 0 } }, { v, type: "CREATE_ROOM", payload: { maxPlayers: 11 } }, { v, type: "PING", payload: {}, extra: 1 },
  ];
  for (const message of bad) assert.equal(decode(JSON.stringify(message)).ok, false, JSON.stringify(message));
  assert.equal(decode("{").ok, false);
  const old = decode(JSON.stringify({ v: 99, hello: 1 }));
  assert.ok(!old.ok && old.reason === "version");
});

test("walking is accepted and cheating is not", () => {
  const step = 265 / 20;
  const mover = newMover(spawn, 0);
  for (let i = 1; i <= 12; i++) {
    assert.equal(applyMove(mover, { x: spawn.x + step * i, y: spawn.y, tick: i * 3 }, i * 50, map, []), "ok", `step ${i}`);
  }
  const at = { x: mover.x, y: mover.y };
  assert.equal(applyMove(mover, { ...at, tick: 36 }, 600, map, []), "stale");
  assert.equal(applyMove(mover, { x: at.x + 200, y: at.y, tick: 60 }, 1000, map, []), "too_far");
  assert.equal(applyMove(mover, { x: at.x + 40, y: at.y, tick: 39 }, 1050, map, []), "too_fast");
  assert.deepEqual({ x: mover.x, y: mover.y }, at, "a refused move changes nothing");
  mover.alive = false;
  assert.equal(applyMove(mover, { ...at, tick: 90 }, 1100, map, []), "dead");
});

test("a client that lies about its clock still cannot run faster than the server allows", () => {
  const mover = newMover(spawn, 0);
  let refused = 0;
  let direction = 1;
  let travelled = 0;
  for (let i = 1; i <= 200; i++) {
    // Twice the real speed, hidden by claiming twice as many ticks.
    if (mover.x > spawn.x + 400) direction = -1;
    if (mover.x < spawn.x + 20) direction = 1;
    const before = mover.x;
    const verdict = applyMove(mover, { x: mover.x + direction * 26.5, y: mover.y, tick: i * 6 }, i * 50, map, []);
    if (verdict !== "ok") refused++;
    travelled += Math.abs(mover.x - before);
  }
  assert.ok(refused > 50, `${refused} refused`);
  assert.ok(travelled / 10 < 265 * 1.2, `average speed was ${travelled / 10}`);
});

test("late packets after a short network stall are not treated as cheating", () => {
  const mover = newMover(spawn, 0);
  const send = (i: number, now: number): string => applyMove(mover, { x: spawn.x + 13.2 * i, y: spawn.y, tick: i * 3 }, now, map, []);
  for (let i = 1; i <= 5; i++) assert.equal(send(i, i * 50), "ok");
  for (let i = 6; i <= 19; i++) assert.equal(send(i, 950), "ok", `late report ${i}`);
});

test("walls, furniture and closed doors stop movement", () => {
  assert.equal(map.isBlocked({ x: 10, y: 10 }, []), true, "outside the building");
  assert.equal(map.isPathBlocked({ x: 60 * 32, y: 69 * 32 }, { x: 77 * 32, y: 69 * 32 }, []), true, "through the meeting table");
  assert.equal(map.isPathBlocked({ x: 60 * 32, y: 63.5 * 32 }, { x: 73 * 32, y: 63.5 * 32 }, []), false, "around it");
  const door = must(map.doors.get("door_meeting"));
  const x = door.collider.x + door.collider.w / 2;
  const inside = { x, y: door.collider.y + 40 };
  const outside = { x, y: door.collider.y - 40 };
  assert.equal(map.isPathBlocked(inside, outside, []), false, "an open door");
  assert.equal(map.isPathBlocked(inside, outside, [door.collider]), true, "a closed door");
});

test("every usable object in the game exists on the server", () => {
  assert.equal(map.doors.size, 12);
  assert.ok(map.objects.size >= 40);
  for (const object of map.objects.values()) {
    assert.ok(object.use === "door" || object.roomId !== "", `${object.id} belongs to a room`);
    if (object.use === "light") assert.ok(map.rooms.some((r) => r.id === object.controls), object.id);
  }
});

test("the rate limiter allows bursts and then a steady rate", () => {
  const bucket = new TokenBucket(10, 5, 0);
  assert.equal(Array.from({ length: 8 }, () => bucket.take(0)).filter(Boolean).length, 5);
  assert.equal(bucket.take(50), false);
  assert.equal(bucket.take(100), true);
});

test("bad configuration is explained", () => {
  assert.throws(() => loadConfig({ PORT: "banana", MAX_CONNECTIONS: "0" }), /PORT[\s\S]*MAX_CONNECTIONS/);
  assert.throws(() => loadConfig({ DEFAULT_MIN_PLAYERS: "9", DEFAULT_MAX_PLAYERS: "4" }), /larger/);
  assert.equal(loadConfig({}).PORT, 8787);
});
