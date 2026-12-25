import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestClient } from "../tools/test-client.js";
import { fillRoom, must, pause, startMatch, startServer } from "./helpers.js";

const { port } = await startServer();

const own = (c: TestClient): { x: number; y: number } => must(must(c.match).players.find((p) => p.id === c.you));

/** Walks in a straight line at normal speed, reporting 20 times a second. */
async function walk(client: TestClient, dx: number, dy: number, reports: number, tick = 0): Promise<{ x: number; y: number }> {
  const at = { ...own(client) };
  for (let i = 1; i <= reports; i++) {
    at.x += dx;
    at.y += dy;
    client.send("PLAYER_MOVEMENT", { tick: tick + i * 3, epoch: client.epoch, x: at.x, y: at.y });
    await pause(50);
  }
  return at;
}

test("four players move at once and everyone sees where the others end up", async () => {
  const clients = await fillRoom(port, 4);
  await startMatch(clients);
  const ends = await Promise.all(clients.map((c, i) => walk(c, [3, -3, 2, 1][i] ?? 0, -5, 10)));
  await pause(120);
  for (const viewer of clients) {
    const last = new Map<number, number[]>();
    let samples = 0;
    for (const m of viewer.inbox.filter((x) => x.type === "PLAYER_MOVEMENT_UPDATED")) {
      for (const move of (m.payload as { moves: number[][] }).moves) {
        last.set(must(move[0]), move);
        samples++;
      }
    }
    assert.equal(last.has(viewer.you), false, "own movement is not echoed");
    assert.equal(samples, 30, "every report of three others arrived");
    clients.forEach((other, i) => {
      if (other === viewer) return;
      const move = must(last.get(other.you));
      assert.ok(Math.hypot(must(move[2]) - must(ends[i]).x, must(move[3]) - must(ends[i]).y) < 0.1);
    });
    assert.ok(!viewer.inbox.some((m) => m.type === "PLAYER_POSITION_CORRECTED"));
  }
});

test("teleporting is undone for the cheater and never shown to others", async () => {
  const everyone = await fillRoom(port, 4);
  const [cheat, witness] = everyone as [TestClient, TestClient];
  await startMatch(everyone);
  const start = own(cheat);
  cheat.send("PLAYER_MOVEMENT", { tick: 3, epoch: 0, x: start.x + 900, y: start.y });
  // Sent before the correction arrives, so it still carries the old epoch and must be ignored.
  cheat.send("PLAYER_MOVEMENT", { tick: 6, epoch: 0, x: start.x + 910, y: start.y });
  const back = await cheat.next("PLAYER_POSITION_CORRECTED");
  assert.deepEqual(back, { x: start.x, y: start.y, epoch: 1 });
  cheat.send("PLAYER_MOVEMENT", { tick: 9, epoch: 1, x: start.x + 5, y: start.y });
  const seen = await witness.next("PLAYER_MOVEMENT_UPDATED");
  assert.deepEqual(seen.moves, [[cheat.you, 9, start.x + 5, start.y]]);
  assert.equal(cheat.inbox.filter((m) => m.type === "PLAYER_POSITION_CORRECTED").length, 0, "one correction, not a flood");
});

test("a message cannot name another player", async () => {
  const [a] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  a.send("PLAYER_MOVEMENT", { tick: 3, epoch: 0, x: 0, y: 0, playerId: 2 });
  assert.equal((await a.next("REQUEST_REJECTED")).code, "INVALID_MESSAGE");
});

test("nobody can move before the match has started", async () => {
  const [host, guest] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  guest.send("PLAYER_READY");
  await host.roomWhere((r) => r.startBlocker === "");
  host.send("START_MATCH");
  await guest.next("MATCH_STARTING");
  const at = own(guest);
  guest.send("PLAYER_MOVEMENT", { tick: 3, epoch: 0, x: at.x + 5, y: at.y });
  await pause(100);
  assert.ok(!host.inbox.some((m) => m.type === "PLAYER_MOVEMENT_UPDATED"));
  assert.equal(await guest.rejected("INTERACT_WITH_OBJECT", { objectId: "door_meeting" }), "WRONG_STATE");
});

test("doors and lights change for everyone, but only from close by", async () => {
  const everyone = await fillRoom(port, 4);
  const [host, guest] = everyone as [TestClient, TestClient];
  await startMatch(everyone);
  assert.equal(await guest.rejected("INTERACT_WITH_OBJECT", { objectId: "switch_meeting" }), "TOO_FAR");
  assert.equal(await guest.rejected("INTERACT_WITH_OBJECT", { objectId: "nonsense" }), "NOT_AVAILABLE");
  // From the first spawn point up along the left side of the room, then right to the switch.
  const at = { ...own(host) };
  let tick = 0;
  const go = async (x: number, y: number): Promise<void> => {
    while (Math.hypot(x - at.x, y - at.y) > 1) {
      const distance = Math.hypot(x - at.x, y - at.y);
      const step = Math.min(13, distance);
      at.x += ((x - at.x) / distance) * step;
      at.y += ((y - at.y) / distance) * step;
      host.send("PLAYER_MOVEMENT", { tick: (tick += 3), epoch: host.epoch, x: at.x, y: at.y });
      await pause(50);
    }
  };
  await go(58 * 32, 72.8 * 32);
  await go(58 * 32, 60.3 * 32);
  await go(65.6 * 32, 60.3 * 32);
  assert.ok(!host.inbox.some((m) => m.type === "PLAYER_POSITION_CORRECTED"), "the walk was legal");
  host.send("INTERACT_WITH_OBJECT", { objectId: "switch_meeting" });
  assert.deepEqual(await guest.next("WORLD_OBJECT_CHANGED"), { kind: "light", objectId: "meeting", on: false });
  assert.equal((await guest.next("PLAYER_INTERACTED")).playerId, host.you);
  await go(69 * 32, 60.6 * 32);
  host.send("INTERACT_WITH_OBJECT", { objectId: "door_meeting" });
  assert.deepEqual(await guest.next("WORLD_OBJECT_CHANGED"), { kind: "door", objectId: "door_meeting", on: false });
  await pause(450);
  // Straight through the closed door.
  for (let i = 0; i < 6; i++) {
    at.y -= 13;
    host.send("PLAYER_MOVEMENT", { tick: (tick += 3), epoch: 0, x: at.x, y: at.y });
    await pause(50);
  }
  const back = await host.next("PLAYER_POSITION_CORRECTED");
  assert.ok(back.y > 58.5 * 32, `stopped inside the room at ${back.y / 32}`);
  // Someone who reconnects is told about the door and the light.
  guest.drop();
  await host.roomWhere((r) => r.players[1]?.connected === false);
  const again = await (await import("../tools/test-client.js")).TestClient.connect(port, "x", 0, guest.token);
  const state = await again.next("MATCH_STARTING");
  assert.deepEqual([state.closedDoors, state.darkRooms, state.running], [["door_meeting"], ["meeting"], true]);
});
