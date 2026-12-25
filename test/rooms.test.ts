import assert from "node:assert/strict";
import { test } from "node:test";
import { TestClient } from "../tools/test-client.js";
import { fillRoom, must, pause, startMatch, startServer } from "./helpers.js";

const { app, port } = await startServer({ RESULTS_MS: "300", LOAD_TIMEOUT_MS: "600" });

test("the server answers on its own", async () => {
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.deepEqual(await response.json(), { status: "ok", protocol: 2 });
});

test("create, join, and see each other's names and colours", async () => {
  const host = await TestClient.connect(port, "Luka", 3);
  const code = await host.create();
  assert.equal(host.room?.state, "WAITING_FOR_PLAYERS");
  const guest = await TestClient.connect(port, "luka", 3);
  await guest.join(code.toLowerCase());
  const seen = await host.roomWhere((r) => r.players.length === 2);
  assert.deepEqual(seen.players.map((p) => p.nickname), ["Luka", "luka_2"], "equal names are told apart");
  assert.deepEqual(seen.players.map((p) => p.look.color), [3, 4], "colours are unique");
  assert.equal(seen.state, "LOBBY");
  assert.equal(seen.hostId, host.you);
  assert.deepEqual((await guest.roomWhere((r) => r.revision >= seen.revision)).players, seen.players, "both see the same room");
  assert.equal((await host.next("PLAYER_JOINED")).player.nickname, "luka_2");
});

test("nothing private is ever sent to other players", async () => {
  const [host, guest] = await fillRoom(port, 2);
  const everything = JSON.stringify([must(guest).inbox, must(guest).room]);
  assert.ok(!everything.includes(must(host).token));
  assert.ok(!/token|hash":|ip"|epoch/i.test(everything), everything);
});

test("changing colour: free ones work, taken ones are refused", async () => {
  const [host, guest] = await fillRoom(port, 2);
  const look = { developer: "sudo", color: 7, accessory: "tinfoil" };
  must(guest).send("UPDATE_APPEARANCE", { look });
  const room = await must(host).roomWhere((r) => r.players[1]?.look.color === 7);
  assert.deepEqual(room.players[1]?.look, look);
  assert.equal(await must(host).rejected("UPDATE_APPEARANCE", { look }), "COLOR_TAKEN");
});

test("ready and cancel ready reach everyone", async () => {
  const [host, guest] = await fillRoom(port, 2);
  assert.equal(must(host).room?.startBlocker, "PLAYERS_NOT_READY");
  must(guest).send("PLAYER_READY");
  assert.equal((await must(host).next("PLAYER_READY_CHANGED")).ready, true);
  await must(host).roomWhere((r) => r.startBlocker === "");
  must(guest).send("PLAYER_UNREADY");
  await must(host).roomWhere((r) => r.startBlocker === "PLAYERS_NOT_READY");
});

test("wrong codes and full rooms are refused", async () => {
  const lost = await TestClient.connect(port, "lost");
  for (const code of ["ZZZZZ", "", "12", "<script>"]) assert.equal(await lost.rejected("JOIN_ROOM", { code }), "ROOM_NOT_FOUND");
  const clients = await fillRoom(port, 10);
  assert.equal(new Set(must(clients[0]).room?.players.map((p) => p.look.color)).size, 10, "ten different colours");
  assert.equal(new Set(must(clients[0]).room?.players.map((p) => p.nickname)).size, 10, "ten different names");
  assert.equal(await lost.rejected("JOIN_ROOM", { code: must(clients[0]?.room).code }), "ROOM_FULL");
});

test("only the host can start, change settings, remove players and end the match", async () => {
  const [host, guest, third] = await fillRoom(port, 3);
  assert.equal(await must(guest).rejected("START_MATCH"), "NOT_HOST");
  assert.equal(await must(guest).rejected("UPDATE_ROOM_SETTINGS", { maxPlayers: 4, minPlayers: 2 }), "NOT_HOST");
  assert.equal(await must(guest).rejected("KICK_PLAYER", { playerId: must(third).you }), "NOT_HOST");
  assert.equal(await must(guest).rejected("END_MATCH"), "NOT_HOST");
  assert.equal(await must(host).rejected("UPDATE_ROOM_SETTINGS", { maxPlayers: 2, minPlayers: 2 }), "INVALID_SETTINGS");
  assert.equal(await must(host).rejected("KICK_PLAYER", { playerId: must(host).you }), "PLAYER_NOT_FOUND");
  must(host).send("KICK_PLAYER", { playerId: must(third).you });
  assert.equal((await must(third).next("ROOM_LEFT")).reason, "KICKED");
  await must(guest).roomWhere((r) => r.players.length === 2);
  assert.equal(await must(third).rejected("JOIN_ROOM", { code: must(host?.room).code }), "BANNED");
});

test("a match needs enough players and everyone ready", async () => {
  const [host, guest] = await fillRoom(port, 2, { minPlayers: 3 });
  assert.equal(must(host).room?.state, "WAITING_FOR_PLAYERS");
  assert.equal(await must(host).rejected("START_MATCH"), "NOT_ENOUGH_PLAYERS");
  must(host).send("UPDATE_ROOM_SETTINGS", { maxPlayers: 8, minPlayers: 2 });
  await must(guest).roomWhere((r) => r.state === "LOBBY" && r.settings.maxPlayers === 8);
  assert.equal(await must(host).rejected("START_MATCH"), "PLAYERS_NOT_READY");
});

test("leaving passes the room on, and the last one out closes it", async () => {
  const [host, guest] = await fillRoom(port, 2);
  const { code } = must(host?.room);
  const before = app.rooms.count;
  must(host).send("LEAVE_ROOM");
  assert.equal((await must(host).next("ROOM_LEFT")).reason, "LEFT");
  assert.equal((await must(guest).next("HOST_CHANGED")).playerId, must(guest).you);
  assert.equal((await must(guest).next("PLAYER_LEFT")).reason, "LEFT");
  must(guest).send("LEAVE_ROOM");
  await must(guest).next("ROOM_LEFT");
  assert.equal(app.rooms.count, before - 1);
  assert.equal(await must(host).rejected("JOIN_ROOM", { code }), "ROOM_NOT_FOUND");
});

test("the whole life of a match, twice in the same room", async () => {
  const clients = await fillRoom(port, 4);
  const [host, guest] = clients;
  for (let round = 0; round < 2; round++) {
    await startMatch(clients);
    const snapshots = clients.map((c) => must(c.match));
    assert.equal(new Set(snapshots.map((s) => s.matchId)).size, 1, "everyone is in the same match");
    assert.equal(new Set(must(snapshots[0]).players.map((p) => `${p.x},${p.y}`)).size, 4, "nobody shares a spawn point");
    assert.equal(must(host).room?.state, "IN_GAME");
    const late = await TestClient.connect(port, "late");
    assert.equal(await late.rejected("JOIN_ROOM", { code: must(host?.room).code }), "MATCH_IN_PROGRESS");
    assert.equal(await must(guest).rejected("PLAYER_READY"), "WRONG_STATE");
    must(host).send("END_MATCH");
    await must(guest).next("MATCH_ENDED");
    await must(guest).roomWhere((r) => r.state === "GAME_OVER");
    const back = await must(guest).roomWhere((r) => r.state === "LOBBY");
    assert.ok(back.players.every((p) => !p.ready), "ready is reset");
  }
});

test("a client that never loads the map cannot hold up the others", async () => {
  const [host, ...guests] = await fillRoom(port, 4);
  for (const guest of guests) guest.send("PLAYER_READY");
  await must(host).roomWhere((r) => r.startBlocker === "");
  must(host).send("START_MATCH");
  await must(host).next("MATCH_STARTING");
  must(host).send("MATCH_LOADED");
  await pause(150);
  assert.equal(must(host).room?.state, "STARTING", "waits first");
  await must(host).next("MATCH_STARTED", 1500);
});
