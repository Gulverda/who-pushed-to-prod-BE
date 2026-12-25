import assert from "node:assert/strict";
import { test } from "node:test";
import { TestClient } from "../tools/test-client.js";
import { fillRoom, must, pause, startMatch, startServer } from "./helpers.js";

const { app, port } = await startServer({ RECONNECT_GRACE_SECONDS: "2" });

test("losing the connection is visible, and the same player can come back", async () => {
  const clients = await fillRoom(port, 3);
  const [host, guest, third] = clients as [TestClient, TestClient, TestClient];
  const you = guest.you;
  guest.drop();
  assert.equal((await host.next("PLAYER_CONNECTION_CHANGED")).connected, false);
  await third.roomWhere((r) => r.players.length === 3 && r.players[1]?.connected === false);
  const back = await TestClient.connect(port, "other_name", 5, guest.token);
  assert.equal(back.token, guest.token);
  const joined = await back.next("ROOM_JOINED");
  assert.equal(joined.you, you, "same identity");
  assert.equal(joined.room.players[1]?.nickname, "player_2", "the name cannot be changed on the way");
  assert.equal((await host.next("PLAYER_CONNECTION_CHANGED")).connected, true);
});

test("reconnecting during a match gives back the position", async () => {
  const everyone = await fillRoom(port, 4);
  const [host, guest] = everyone as [TestClient, TestClient];
  await startMatch(everyone);
  const start = must(must(guest.match).players.find((p) => p.id === guest.you));
  guest.send("PLAYER_MOVEMENT", { tick: 3, epoch: 0, x: start.x - 10, y: start.y });
  await host.next("PLAYER_MOVEMENT_UPDATED");
  guest.drop();
  await host.next("PLAYER_CONNECTION_CHANGED");
  const back = await TestClient.connect(port, "x", 0, guest.token);
  const state = await back.next("MATCH_STARTING");
  assert.equal(state.running, true);
  assert.equal(must(state.players.find((p) => p.id === guest.you)).x, start.x - 10);
  back.send("MATCH_LOADED");
  await back.next("MATCH_STARTED");
  // A new process counts its ticks from zero again.
  back.send("PLAYER_MOVEMENT", { tick: 1, epoch: state.epoch, x: start.x - 12, y: start.y });
  assert.equal(must((await host.next("PLAYER_MOVEMENT_UPDATED")).moves[0])[2], start.x - 12);
});

test("when time runs out the player is removed and the token stops working", async () => {
  const [host, guest] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  guest.drop();
  assert.equal((await host.next("PLAYER_LEFT", 5000)).reason, "TIMEOUT");
  const back = await TestClient.open(port);
  back.send("HELLO", { nickname: "late", look: { developer: "pixel", color: 0, accessory: "none" }, sessionToken: guest.token });
  const welcome = await back.next("WELCOME");
  assert.equal(welcome.resumed, false);
  assert.notEqual(welcome.sessionToken, guest.token);
  await pause(50);
  assert.equal(back.room, null);
});

test("a guessed or made-up token gives a new identity, not someone else's", async () => {
  const [, guest] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  guest.drop();
  for (const token of ["", "x", String(guest.you), guest.token.slice(0, -1), `${guest.token}x`]) {
    const thief = await TestClient.open(port);
    thief.send("HELLO", { nickname: "thief", look: { developer: "pixel", color: 0, accessory: "none" }, sessionToken: token });
    assert.equal((await thief.next("WELCOME")).resumed, false);
    thief.drop();
  }
});

test("the host's rights move on disconnect and do not come back", async () => {
  const [host, guest] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  host.drop();
  assert.equal((await guest.next("HOST_CHANGED")).playerId, guest.you);
  const back = await TestClient.connect(port, "x", 0, host.token);
  await back.next("ROOM_JOINED");
  assert.equal(await back.rejected("START_MATCH"), "NOT_HOST");
});

test("a second window with the same token replaces the first", async () => {
  const [host, guest] = (await fillRoom(port, 2)) as [TestClient, TestClient];
  const second = await TestClient.connect(port, "x", 0, guest.token);
  assert.equal((await guest.next("CONNECTION_ERROR")).code, "SESSION_REPLACED");
  assert.equal(await guest.whenClosed(), 4001);
  await second.next("ROOM_JOINED");
  await pause(100);
  assert.equal((await host.roomWhere(() => true)).players[1]?.connected, true, "closing the old window does not log out the new one");
});

test("rooms that everyone abandoned disappear", async () => {
  const clients = await fillRoom(port, 3);
  const before = app.rooms.count;
  clients.forEach((c) => c.drop());
  await pause(3400);
  assert.ok(app.rooms.count < before);
  const visitor = await TestClient.connect(port, "visitor");
  assert.equal(await visitor.rejected("JOIN_ROOM", { code: must(clients[0]?.room).code }), "ROOM_NOT_FOUND");
});

test("garbage, floods and oversized messages only hurt the sender", async () => {
  const good = await TestClient.connect(port, "good");
  const garbage = await TestClient.connect(port, "bad");
  for (let i = 0; i < 12; i++) garbage.raw("}{");
  assert.equal(await garbage.whenClosed(), 4002);
  const large = await TestClient.connect(port, "large");
  large.raw("x".repeat(5000));
  assert.equal(await large.whenClosed(), 1009);
  const flood = await TestClient.connect(port, "flood");
  for (let i = 0; i < 400; i++) flood.send("PING", { sentAt: i });
  assert.equal(await flood.whenClosed(), 4003);
  const old = await TestClient.open(port);
  old.raw(JSON.stringify({ v: 0, type: "HELLO", payload: {} }));
  assert.equal((await old.next("CONNECTION_ERROR")).code, "PROTOCOL_MISMATCH");
  assert.equal(await old.whenClosed(), 4000);
  const rude = await TestClient.open(port);
  assert.equal(await rude.rejected("CREATE_ROOM"), "INVALID_MESSAGE");
  const guesser = await TestClient.connect(port, "guess");
  const answers: string[] = [];
  for (let i = 0; i < 12; i++) answers.push(await guesser.rejected("JOIN_ROOM", { code: "ZZZZZ" }));
  assert.deepEqual([answers[0], answers.at(-1)], ["ROOM_NOT_FOUND", "RATE_LIMITED"]);
  good.send("PING", { sentAt: 1 });
  await good.next("PONG");
});

test("a connection that never says HELLO is closed", async () => {
  const silent = await TestClient.open(port);
  assert.equal(await silent.whenClosed(), 4004);
});

test("connections per address are limited, and other paths do not exist", async () => {
  const small = await startServer({ MAX_CONNECTIONS_PER_IP: "3" });
  const open = [];
  for (let i = 0; i < 3; i++) open.push(await TestClient.open(small.port));
  await assert.rejects(TestClient.open(small.port), /429/);
  await assert.rejects(TestClient.open(port, "/admin"), /404/);
  open.forEach((c) => c.drop());
});

test("behind a host that names the player's address, everyone has their own limit", async () => {
  const hosted = await startServer({ MAX_CONNECTIONS_PER_IP: "1", CLIENT_IP_HEADER: "CF-Connecting-IP" });
  const from = (ip: string): Promise<TestClient> => TestClient.open(hosted.port, "/ws", { "cf-connecting-ip": ip });
  const open = [await from("203.0.113.1"), await from("203.0.113.2")];
  await assert.rejects(from("203.0.113.1"), /429/);
  open.forEach((c) => c.drop());
});
