import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredRoom } from "../src/modules/rooms/room.js";
import type { RoomStore } from "../src/modules/storage/room-store.js";
import { TestClient } from "../tools/test-client.js";
import { Game } from "./game.js";
import { must, pause, startServer } from "./helpers.js";

const server = await startServer({ RECONNECT_GRACE_SECONDS: "1" });

test("Developers win by finishing their tasks, and everyone sees the same progress", async () => {
  const game = await Game.start(server, 4, { tasksPerPlayer: 2 });
  let done = 0;
  for (const developer of game.developers) {
    for (let i = 0; i < 2; i++) {
      await game.doTask(developer);
      const seen = await game.all("TASK_PROGRESS");
      done++;
      for (const { tasks } of seen) assert.deepEqual([tasks.done, tasks.total], [done, 6]);
    }
  }
  const results = await game.all("MATCH_ENDED");
  const result = must(results[0]);
  assert.deepEqual([result.winner, result.reason], ["developers", "TASKS_DONE"]);
  assert.deepEqual(results[3], result, "everyone gets the same result");
  assert.deepEqual(result.players.map((p) => p.role).sort(), ["developer", "developer", "developer", "hacker"], "now the roles are shown");
  assert.equal(result.players.reduce((sum, p) => sum + p.tasksDone, 0), 6);
});

test("tasks cannot be cheated", async () => {
  const game = await Game.start(server, 5, { tasksPerPlayer: 2 });
  const [a, b] = game.developers as [TestClient, TestClient];
  const task = must(a.me?.tasks[0]);
  const answer = game.match.tasks.solution(task.id);
  assert.equal(await a.rejected("SUBMIT_TASK", { taskId: task.id, answer }), "NOT_AVAILABLE", "without opening it");
  game.placeAt(a, task.station);
  a.send("INTERACT_WITH_OBJECT", { objectId: task.station });
  const granted = await a.next("INTERACTION_GRANTED");
  assert.ok(!JSON.stringify(granted).includes("solution"));
  assert.equal(await b.rejected("SUBMIT_TASK", { taskId: task.id, answer }), "NOT_AVAILABLE", "somebody else's task");
  const at = { ...game.player(a) };
  game.place(a, { x: at.x, y: at.y + 2000 });
  assert.equal(await a.rejected("SUBMIT_TASK", { taskId: task.id, answer }), "TOO_FAR");
  game.place(a, at);
  a.send("SUBMIT_TASK", { taskId: task.id, answer: "nonsense" });
  assert.equal((await a.next("TASK_JUDGED")).verdict.status, "wrong");
  assert.equal(await a.rejected("SUBMIT_TASK", { taskId: task.id, answer }), "RATE_LIMITED", "no trying out answers by script");
  await pause(420);
  await game.doTask(a);
  const before = game.match.tasks.progress().done;
  assert.equal(before, 1);
  assert.equal(await a.rejected("SUBMIT_TASK", { taskId: task.id, answer }), "NOT_AVAILABLE", "not twice");
  assert.equal(game.match.tasks.progress().done, 1);
  const own = must(game.hacker.me?.hacker?.cover[0]);
  game.placeAt(game.hacker, own.station);
  game.hacker.send("INTERACT_WITH_OBJECT", { objectId: own.station });
  assert.notEqual((await game.hacker.next("INTERACTION_GRANTED")).use, "task", "a Hacker cannot help the team by accident");
});

test("every puzzle accepts its solution and refuses nonsense", async () => {
  const { data } = (await Game.start(server)).match;
  for (const definition of data.tasks) {
    const puzzle = must(data.puzzles[definition.kind]);
    for (let round = 0; round < 25; round++) {
      const state = puzzle.create(definition.settings, (n) => Math.floor(Math.random() * n));
      const { step } = puzzle.view(state);
      assert.equal(step, 0, definition.id);
      for (const nonsense of [-1, "x", [], ["a", "b"], [1, 2, 3, 4, 5, 6]]) assert.equal(puzzle.submit(state, nonsense).status, "wrong", definition.id);
      let verdict = puzzle.submit(state, puzzle.solution(state));
      for (let i = 0; i < 9 && verdict.status === "step"; i++) verdict = puzzle.submit(state, puzzle.solution(state));
      assert.equal(verdict.status, "done", definition.id);
    }
  }
});

test("Developers win by voting out the last Hacker", async () => {
  const game = await Game.start(server, 5);
  game.ready();
  await game.callMeeting(game.developer());
  await game.startVoting();
  const result = await game.vote(game.developers.map((d) => [d, game.hacker.you]));
  assert.equal(result.eliminatedId, game.hacker.you);
  assert.equal(must((await game.all("MATCH_ENDED"))[0]).reason, "HACKERS_REMOVED");
});

test("Hackers win as soon as they are as many as the Developers", async () => {
  const game = await Game.start(server, 4);
  game.ready();
  await game.eliminate(game.developer(0));
  await pause(60);
  assert.equal(game.clients[0]?.room?.state, "IN_GAME");
  game.ready();
  await game.eliminate(game.developer(1));
  const end = must((await game.all("MATCH_ENDED"))[0]);
  assert.deepEqual([end.winner, end.reason, end.stats.eliminations], ["hackers", "HACKERS_OUTNUMBER", 2]);
  assert.equal(end.players.find((p) => p.role === "hacker")?.eliminations, 2);
});

test("the work of a player who was found is handed on, so the team can still win", async () => {
  const game = await Game.start(server, 5, { tasksPerPlayer: 2 });
  game.ready();
  const [victim, a, b, c] = game.developers as [TestClient, TestClient, TestClient, TestClient];
  await game.eliminate(victim);
  assert.equal(game.match.tasks.of(a.you).length, 2, "nobody is told by getting work");
  await game.callMeeting(a);
  assert.equal([a, b, c].reduce((sum, d) => sum + game.match.tasks.of(d.you).length, 0), 8);
  assert.equal(game.match.tasks.progress().total, 8);
});

test("a Hacker who leaves ends the match, a Developer who leaves can hand victory to the Hackers", async () => {
  const one = await Game.start(server, 5);
  one.hacker.send("LEAVE_ROOM");
  const end = must((await one.all("MATCH_ENDED", one.developers))[0]);
  assert.equal(end.reason, "HACKERS_REMOVED");
  assert.equal(end.players.find((p) => p.role === "hacker")?.left, true);
  const two = await Game.start(server, 4);
  two.developer(0).drop();
  await pause(100);
  assert.equal(two.hacker.room?.state, "IN_GAME", "a lost connection alone changes nothing");
  await two.hacker.next("PLAYER_LEFT", 4000);
  two.developer(1).send("LEAVE_ROOM");
  assert.equal((await two.hacker.next("MATCH_ENDED")).reason, "HACKERS_OUTNUMBER");
});

test("leaving in the middle of a vote removes that player's vote and lets the rest finish", async () => {
  const game = await Game.start(server, 6);
  game.ready();
  const [a, b, c, d] = game.developers as [TestClient, TestClient, TestClient, TestClient];
  await game.callMeeting(a);
  await game.startVoting();
  a.send("CAST_VOTE", { targetId: b.you });
  await c.next("VOTE_CAST");
  a.send("LEAVE_ROOM");
  await a.next("ROOM_LEFT");
  for (const voter of [b, c, d, game.developer(4), game.hacker]) voter.send("CAST_VOTE", { targetId: 0 });
  const { result } = await b.next("VOTING_ENDED");
  assert.deepEqual(result.tally, [{ targetId: 0, votes: 5 }]);
});

test("too few players left while loading: back to the lobby", async () => {
  const { fillRoom } = await import("./helpers.js");
  const clients = await fillRoom(server.port, 4, { minPlayers: 4 });
  const [host, guest] = clients as [TestClient, TestClient];
  clients.slice(1).forEach((c) => c.send("PLAYER_READY"));
  await host.roomWhere((r) => r.startBlocker === "");
  host.send("START_MATCH");
  await guest.next("MATCH_STARTING");
  guest.send("LEAVE_ROOM");
  await host.roomWhere((r) => r.state === "WAITING_FOR_PLAYERS");
});

test("the host can end the match and skip the results, others cannot", async () => {
  const game = await Game.start(server, 4);
  const [host, guest] = game.clients as [TestClient, TestClient];
  assert.equal(await guest.rejected("END_MATCH"), "NOT_HOST");
  assert.equal(await host.rejected("RETURN_TO_LOBBY"), "WRONG_STATE");
  host.send("END_MATCH");
  assert.equal((await guest.next("MATCH_ENDED")).winner, "nobody");
  assert.equal(await guest.rejected("RETURN_TO_LOBBY"), "NOT_HOST");
  host.send("RETURN_TO_LOBBY");
  await guest.roomWhere((r) => r.state === "LOBBY");
});

test("nothing secret reaches the wrong player in a whole match", async () => {
  const game = await Game.start(server, 7, { hackers: 2, sabotageCooldown: 5 });
  game.ready();
  const [hacker, partner] = game.hackers as [TestClient, TestClient];
  const [victim, a, b] = game.developers as [TestClient, TestClient, TestClient];
  hacker.send("USE_ABILITY", { ability: "cicd", target: "cicd" });
  await game.all("SABOTAGE_STARTED");
  await game.eliminate(victim, hacker);
  hacker.send("OPEN_LOGS");
  await hacker.next("LOGS_OPENED");
  await game.callMeeting(a);
  await game.startVoting();
  await game.vote([[a, b.you], [b, a.you], [partner, 0]]);
  await game.all("MATCH_RESUMED");
  a.drop();
  const back = await TestClient.connect(server.port, "x", 0, a.token);
  back.keepTranscript = true;
  await back.next("MATCH_STARTING");
  back.send("MATCH_LOADED");
  await back.next("MATCH_STARTED");
  for (const developer of [...game.developers, back]) {
    const text = developer.transcript.join("\n");
    for (const secret of ['"role":"hacker"', "teammates\":[", "startedBy", "killReady", "LOGS_OPENED", "puzzle\"", "\"bug\"", "tokenHash", "noticedBy", "seenBodies"]) {
      assert.ok(!text.includes(secret), `${secret} was sent to a Developer`);
    }
  }
  // Public room messages never mention the match at all.
  const rooms = a.transcript.filter((t) => t.includes('"ROOM_STATE_UPDATED"')).join("");
  assert.ok(!/role|alive|hacker"/.test(rooms), rooms.slice(0, 400));
});

test("a running match survives a server restart, meeting and secrets included", async () => {
  const saved = new Map<string, string>();
  const store: RoomStore = {
    name: "test",
    save: async (room) => void saved.set(room.code, JSON.stringify(room)),
    remove: async (code) => void saved.delete(code),
    loadAll: async () => [...saved.values()].map((text) => JSON.parse(text) as StoredRoom),
    close: async () => undefined,
  };
  const first = await startServer({}, store);
  const game = await Game.start(first, 5);
  game.ready();
  const [victim, a] = game.developers as [TestClient, TestClient];
  game.hacker.send("USE_ABILITY", { ability: "malware", target: "database" });
  await a.next("SABOTAGE_STARTED");
  await game.eliminate(victim);
  await game.callMeeting(a);
  a.send("SEND_CHAT", { text: "before" });
  await a.next("CHAT_MESSAGE");
  await first.app.stop();
  const second = await startServer({}, store);
  const back = await TestClient.connect(second.port, "x", 0, a.token);
  const state = await back.next("MATCH_STARTING");
  assert.equal(state.phase, "EMERGENCY_MEETING");
  assert.deepEqual(state.you?.tasks.map((t) => t.id), game.match.tasks.of(a.you).map((t) => t.id));
  assert.deepEqual(must(state.meeting).chat.map((l) => l.text), ["before"]);
  assert.equal(state.sabotages.length, 1);
  assert.deepEqual(state.eliminated, [victim.you]);
  const evil = await TestClient.connect(second.port, "x", 0, game.hacker.token);
  assert.equal((await evil.next("MATCH_STARTING")).you?.role, "hacker");
  const running = must(second.app.rooms.find(must(back.room).code)?.running);
  running.flow.fastForward(200_000, performance.now());
  await back.next("VOTING_STARTED");
  back.send("CAST_VOTE", { targetId: evil.you });
  evil.send("CAST_VOTE", { targetId: evil.you });
  assert.equal((await back.next("VOTING_ENDED")).result.eliminatedId, evil.you, "only people who are here have to vote");
  assert.equal((await back.next("MATCH_ENDED")).winner, "developers");
});
