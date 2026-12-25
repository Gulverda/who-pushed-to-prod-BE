import assert from "node:assert/strict";
import { test } from "node:test";
import { dealRoles } from "../src/modules/matches/roles.js";
import { evaluate } from "../src/modules/matches/win-conditions.js";
import { hackerCount } from "../src/shared/match-settings.js";
import { Game } from "./game.js";
import { fillRoom, must, startServer } from "./helpers.js";
import { TestClient } from "../tools/test-client.js";

const server = await startServer({ LOWEST_MIN_PLAYERS: "4", DEFAULT_MIN_PLAYERS: "4" });

test("the number of Hackers fits the number of players", () => {
  assert.deepEqual([4, 5, 6, 7, 8, 9, 10].map((n) => hackerCount(0, n)), [1, 1, 1, 2, 2, 2, 2]);
  assert.deepEqual([4, 5, 6, 7, 10].map((n) => hackerCount(3, n)), [1, 2, 2, 3, 3], "never half of the players or more");
});

test("every player is equally likely to become the Hacker", () => {
  const ids = [1, 2, 3, 4, 5];
  const counts = new Map(ids.map((id) => [id, 0]));
  for (let i = 0; i < 5000; i++) for (const [id, role] of dealRoles(ids, 1)) if (role === "hacker") counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const [id, count] of counts) assert.ok(count > 850 && count < 1150, `player ${id}: ${count} of 5000`);
});

test("three players cannot start, four can", async () => {
  const clients = await fillRoom(server.port, 3);
  const host = must(clients[0]);
  clients.slice(1).forEach((c) => c.send("PLAYER_READY"));
  assert.equal(host.room?.state, "WAITING_FOR_PLAYERS");
  assert.equal(await host.rejected("START_MATCH"), "NOT_ENOUGH_PLAYERS");
  assert.equal(await host.rejected("UPDATE_ROOM_SETTINGS", { minPlayers: 3 }), "INVALID_SETTINGS", "the host cannot go below four");
  await (await TestClient.connect(server.port, "fourth")).join(must(host.room).code);
  await host.roomWhere((r) => r.state === "LOBBY" && r.startBlocker === "PLAYERS_NOT_READY");
});

test("each player learns only their own role, and Hackers learn who their partners are", async () => {
  const game = await Game.start(server, 8);
  assert.equal(game.hackers.length, 2);
  assert.equal(game.developers.length, 6);
  const [a, b] = game.hackers as [TestClient, TestClient];
  assert.deepEqual([a.me?.hacker?.teammates, b.me?.hacker?.teammates], [[b.you], [a.you]]);
  for (const client of game.developers) {
    assert.equal(client.me?.hacker, null);
    assert.equal(client.me?.tasks.length, 4);
    assert.ok(!client.transcript.join("\n").includes('"role":"hacker"'), "no Developer ever received the word as a role");
  }
  assert.deepEqual(a.me?.tasks, [], "Hackers have no real tasks");
  assert.equal(a.me?.hacker?.cover.length, 4);
  assert.equal(must(await a.next("ROLE_ASSIGNED")).tasks.total, 24);
});

test("a role cannot be chosen, changed or asked for", async () => {
  const game = await Game.start(server);
  const developer = game.developer();
  assert.equal(await developer.rejected("PLAYER_READY", { role: "hacker" }), "INVALID_MESSAGE");
  developer.raw(JSON.stringify({ v: 2, type: "ROLE_ASSIGNED", id: 90, payload: { role: "hacker" } }));
  assert.equal((await developer.next("REQUEST_REJECTED")).code, "INVALID_MESSAGE");
  assert.equal(await developer.rejected("ELIMINATE_PLAYER", { targetId: game.hacker.you }), "NOT_ALLOWED");
  assert.equal(await developer.rejected("USE_ABILITY", { ability: "malware", target: "server" }), "NOT_ALLOWED");
  assert.equal(await developer.rejected("OPEN_LOGS"), "NOT_ALLOWED");
  assert.equal(await developer.rejected("TAMPER_LOG", { entryId: 1, blameId: 0 }), "NOT_ALLOWED");
  assert.equal(game.player(developer).role, "developer");
});

test("the host sets the rules before the match and nobody can during it", async () => {
  const clients = await fillRoom(server.port, 4);
  const host = must(clients[0]);
  const rules = { hackers: 1, discussionSeconds: 60, votingSeconds: 20, meetingsPerPlayer: 2, tasksPerPlayer: 2, taskGoalPercent: 75, killCooldown: 10, killRange: "long", sabotageCooldown: 10, anonymousVotes: true, criticalSabotage: false };
  host.send("UPDATE_ROOM_SETTINGS", rules);
  const room = await must(clients[1]).roomWhere((r) => r.settings.tasksPerPlayer === 2);
  assert.deepEqual(room.settings, { ...rules, maxPlayers: 10, minPlayers: 4 });
  for (const bad of [{ hackers: 4 }, { discussionSeconds: 1 }, { killRange: "map" }, { taskGoalPercent: 0 }, { killCooldown: 0 }, { role: "x" }]) {
    assert.equal(await host.rejected("UPDATE_ROOM_SETTINGS", bad), "INVALID_MESSAGE", JSON.stringify(bad));
  }
  const game = await Game.start(server, 4, { tasksPerPlayer: 2, taskGoalPercent: 50 });
  assert.equal(await must(game.clients[0]).rejected("UPDATE_ROOM_SETTINGS", { killCooldown: 5 }), "WRONG_STATE");
  assert.deepEqual(game.match.tasks.progress(), { done: 0, total: 3, percent: 0 });
});

test("who wins", () => {
  const players = (hackers: number, developers: number) => [
    ...Array.from({ length: hackers }, () => ({ role: "hacker" as const, alive: true })),
    ...Array.from({ length: developers }, () => ({ role: "developer" as const, alive: true })),
    { role: "developer" as const, alive: false },
  ];
  const result = (hackers: number, developers: number, tasksDone = false, criticalFailure = false) =>
    evaluate({ players: players(hackers, developers), tasksDone, criticalFailure })?.reason ?? "";
  assert.equal(result(1, 3), "");
  assert.equal(result(1, 1), "HACKERS_OUTNUMBER");
  assert.equal(result(2, 3), "");
  assert.equal(result(2, 2), "HACKERS_OUTNUMBER");
  assert.equal(result(0, 1), "HACKERS_REMOVED");
  assert.equal(result(1, 3, true), "TASKS_DONE");
  assert.equal(result(1, 3, false, true), "CRITICAL_FAILURE");
  assert.equal(result(0, 0), "HACKERS_REMOVED");
});
