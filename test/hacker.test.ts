import assert from "node:assert/strict";
import { test } from "node:test";
import { Game, SPOT } from "./game.js";
import { must, pause, startServer } from "./helpers.js";
import type { TestClient } from "../tools/test-client.js";

const server = await startServer();

test("elimination: the victim is out, the Hacker waits, and only people nearby are told", async () => {
  const game = await Game.start(server, 6);
  const { hacker } = game;
  const [victim, witness, far, crowd] = game.developers as [TestClient, TestClient, TestClient, TestClient];
  game.ready();
  game.place(victim, SPOT.breakRoom);
  game.place(hacker, SPOT.nearBreakRoom);
  game.place(witness, { x: SPOT.breakRoom.x + 150, y: SPOT.breakRoom.y });
  game.place(crowd, { x: SPOT.breakRoom.x + 200, y: SPOT.breakRoom.y });
  hacker.send("ELIMINATE_PLAYER", { targetId: victim.you });
  const seen = await witness.next("PLAYER_ELIMINATED");
  assert.equal(seen.fresh, true);
  assert.equal(seen.body.playerId, victim.you);
  assert.deepEqual(Object.keys(seen), ["body", "fresh"], "the message does not say who did it");
  const note = (await witness.next("EVIDENCE_NOTED")).entry;
  assert.match(note.text, /went down in Break Room\. Close by were .+, .+/);
  await victim.next("PLAYER_ELIMINATED");
  assert.equal((await victim.next("PRIVATE_STATE")).you.alive, false);
  const wait = must((await hacker.next("PRIVATE_STATE")).you.hacker).killReadyMs;
  assert.ok(wait > 24_000 && wait <= 25_000, `${wait}`);
  await pause(80);
  assert.ok(!far.inbox.some((m) => m.type === "PLAYER_ELIMINATED"), "nobody far away knows");
  assert.ok(!far.transcript.join("").includes("alive\":false"));
  // Walking up to the body later reveals it.
  game.place(far, SPOT.breakRoom);
  assert.equal((await far.next("PLAYER_ELIMINATED")).fresh, false);
});

test("invalid eliminations are refused and change nothing", async () => {
  const game = await Game.start(server, 8, { hackers: 2 });
  const [hacker, partner] = game.hackers as [TestClient, TestClient];
  const [victim, other] = game.developers as [TestClient, TestClient];
  game.place(victim, SPOT.breakRoom);
  game.place(hacker, SPOT.nearBreakRoom);
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: victim.you }), "ON_COOLDOWN", "not right at the start");
  game.ready();
  assert.equal(await victim.rejected("ELIMINATE_PLAYER", { targetId: other.you }), "NOT_ALLOWED");
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: hacker.you }), "INVALID_TARGET");
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: partner.you }), "INVALID_TARGET");
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: 999 }), "INVALID_TARGET");
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: other.you }), "TOO_FAR");
  // The door strip of the Meeting Room is a wall while the door is closed.
  const door = must(game.match.data.map.doors.get("door_meeting")).collider;
  game.place(victim, { x: door.x + door.w / 2, y: door.y - 30 });
  game.place(hacker, { x: door.x + door.w / 2, y: door.y + 42 });
  game.match.world.toggleDoor(must(game.match.data.map.objects.get("door_meeting")), [], performance.now());
  await pause(400);
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: victim.you }), "TOO_FAR", "not through a closed door");
  assert.equal(game.match.living.length, 8);
  await game.eliminate(victim, hacker);
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: other.you }), "ON_COOLDOWN");
  game.ready();
  assert.equal(await hacker.rejected("ELIMINATE_PLAYER", { targetId: victim.you }), "INVALID_TARGET", "already out");
  await game.eliminate(other, hacker);
  assert.equal(game.match.stats.eliminations, 2);
});

test("two Hackers on the same victim at once count as one elimination", async () => {
  const game = await Game.start(server, 8, { hackers: 2 });
  game.ready();
  const [a, b] = game.hackers as [TestClient, TestClient];
  const victim = game.developer();
  game.place(victim, SPOT.breakRoom);
  game.place(a, SPOT.nearBreakRoom);
  game.place(b, SPOT.nearBreakRoom);
  for (const hacker of [a, b]) hacker.send("ELIMINATE_PLAYER", { targetId: victim.you });
  const refused = await Promise.race([a.next("REQUEST_REJECTED"), b.next("REQUEST_REJECTED")]);
  assert.equal(refused.code, "INVALID_TARGET");
  assert.equal(game.match.stats.eliminations, 1);
  assert.equal(game.match.bodies.length, 1);
});

test("an eliminated player can only watch", async () => {
  const game = await Game.start(server, 6);
  game.ready();
  const victim = game.developer();
  await game.eliminate(victim);
  const at = { ...game.player(victim) };
  victim.send("PLAYER_MOVEMENT", { tick: 900, epoch: victim.epoch, x: at.x + 5, y: at.y });
  assert.equal(await victim.rejected("INTERACT_WITH_OBJECT", { objectId: "door_meeting" }), "NOT_ALIVE");
  assert.equal(await victim.rejected("REPORT_BODY", { bodyId: 1 }), "NOT_ALIVE");
  assert.equal(await victim.rejected("SUBMIT_TASK", { taskId: must(victim.me?.tasks[0]).id, answer: 1 }), "NOT_ALIVE");
  assert.equal(game.player(victim).x, at.x, "no movement");
  // Spectating works: they still get everyone's movement.
  const walker = game.developer(1);
  const from = game.player(walker);
  walker.send("PLAYER_MOVEMENT", { tick: 900, epoch: walker.epoch, x: from.x + 4, y: from.y });
  const moves = await victim.next("PLAYER_MOVEMENT_UPDATED", 3000, (p) => p.moves.some((m) => m[0] === walker.you));
  assert.ok(moves);
  await game.callMeeting(walker);
  await game.startVoting();
  assert.equal(await victim.rejected("CAST_VOTE", { targetId: 0 }), "NOT_ALIVE");
  assert.equal(await victim.rejected("PRESENT_EVIDENCE", { entryId: 1 }), "NOT_ALIVE");
  assert.equal(await walker.rejected("CAST_VOTE", { targetId: victim.you }), "INVALID_TARGET", "and nobody can vote for them");
});

test("malware on the servers: visible to all, blocks CI/CD, and is repaired once", async () => {
  const game = await Game.start(server, 6);
  const { hacker } = game;
  assert.equal(await hacker.rejected("USE_ABILITY", { ability: "malware", target: "server" }), "ON_COOLDOWN");
  game.ready();
  hacker.send("USE_ABILITY", { ability: "malware", target: "server" });
  const [first] = await game.all("SABOTAGE_STARTED");
  const { sabotage } = must(first);
  assert.deepEqual(Object.keys(sabotage).sort(), ["critical", "doors", "id", "remainingMs", "target", "type"], "nothing says who did it");
  assert.equal(sabotage.critical, true);
  assert.equal(await hacker.rejected("USE_ABILITY", { ability: "cicd", target: "cicd" }), "NOT_AVAILABLE", "one broken system at a time");
  assert.equal(await hacker.rejected("USE_ABILITY", { ability: "malware", target: "coffee" }), "ON_COOLDOWN");
  const [a, b] = game.developers as [TestClient, TestClient];
  game.placeAt(a, "ci_dev");
  assert.equal(await a.rejected("INTERACT_WITH_OBJECT", { objectId: "ci_dev" }), "NOT_AVAILABLE");
  game.placeAt(a, "meeting_button");
  assert.equal(await a.rejected("INTERACT_WITH_OBJECT", { objectId: "meeting_button" }), "NOT_AVAILABLE", "no button during a critical failure");
  // Two people work on it at once. Only the first one repairs it.
  for (const c of [a, b]) {
    game.placeAt(c, "server_console");
    c.send("INTERACT_WITH_OBJECT", { objectId: "server_console" });
    await c.next("INTERACTION_GRANTED");
  }
  await game.repair(a, "server_console");
  const [end] = await game.all("SABOTAGE_ENDED");
  assert.deepEqual([must(end).target, must(end).repairedBy], ["server", a.you]);
  assert.equal(await b.rejected("SUBMIT_TASK", { taskId: `fix_${sabotage.id}`, answer: "power" }), "NOT_AVAILABLE", "no second repair");
  assert.equal(game.match.stats.repairs, 1);
});

test("a critical failure that nobody repairs ends the match, unless the host turned that off", async () => {
  const game = await Game.start(server, 4);
  game.ready();
  game.hacker.send("USE_ABILITY", { ability: "malware", target: "server" });
  await game.all("SABOTAGE_STARTED");
  game.forward(76_000);
  const [end] = await game.all("MATCH_ENDED");
  assert.deepEqual([must(end).winner, must(end).reason], ["hackers", "CRITICAL_FAILURE"]);
  const calm = await Game.start(server, 4, { criticalSabotage: false });
  calm.ready();
  calm.hacker.send("USE_ABILITY", { ability: "malware", target: "server" });
  assert.equal(must((await calm.all("SABOTAGE_STARTED"))[0]).sabotage.critical, false);
  calm.forward(76_000);
  assert.equal(must((await calm.all("SABOTAGE_ENDED"))[0]).repairedBy, 0);
  assert.equal(calm.clients[0]?.room?.state, "IN_GAME");
});

test("malware in the database scrambles the access log, in the network it stops cameras and computers", async () => {
  const game = await Game.start(server, 5, { tasksPerPlayer: 1 });
  game.ready();
  // Somebody with an own task at that terminal would get the task instead of the log.
  const reader = must(game.developers.find((c) => !game.match.privateState(c.you)?.tasks.some((t) => t.station === "badge_log")));
  game.match.evidence.add("access", "public", game.match.clock, "NOC", "{who} entered the NOC", [reader.you]);
  const read = async (): Promise<string> => {
    game.placeAt(reader, "badge_log");
    reader.send("INTERACT_WITH_OBJECT", { objectId: "badge_log" });
    return JSON.stringify((await reader.next("INTERACTION_GRANTED")).entries);
  };
  assert.match(await read(), /NOC/);
  game.hacker.send("USE_ABILITY", { ability: "malware", target: "database" });
  await game.all("SABOTAGE_STARTED");
  assert.ok(!(await read()).includes("NOC"));
  await game.repair(reader, "db_replica");
  await game.all("SABOTAGE_ENDED");
  assert.match(await read(), /NOC/);
  game.ready();
  game.hacker.send("USE_ABILITY", { ability: "malware", target: "network" });
  await game.all("SABOTAGE_STARTED");
  game.placeAt(reader, "cctv_desk");
  reader.send("INTERACT_WITH_OBJECT", { objectId: "cctv_desk" });
  const answer = (await reader.next("INTERACTION_GRANTED")).task?.kind;
  assert.equal(answer, "firewall", "the security desk is where the network gets repaired");
  game.placeAt(reader, "desk_commits");
  assert.equal(await reader.rejected("INTERACT_WITH_OBJECT", { objectId: "desk_commits" }), "NOT_AVAILABLE");
  await game.repair(reader, "noc_console");
  await game.all("SABOTAGE_ENDED");
});

test("a broken pipeline must be restored at a CI/CD terminal", async () => {
  const game = await Game.start(server, 5);
  game.ready();
  game.hacker.send("USE_ABILITY", { ability: "cicd", target: "cicd" });
  await game.all("SABOTAGE_STARTED");
  await game.repair(game.developer(), "ci_lab");
  assert.equal(must((await game.all("SABOTAGE_ENDED"))[0]).target, "cicd");
});

test("a lockdown closes doors, holds them and opens them again", async () => {
  const game = await Game.start(server, 5);
  game.ready();
  const { map } = game.match.data;
  const strip = must(map.doors.get("door_meeting")).collider;
  const blocker = game.developer();
  game.place(blocker, { x: strip.x + strip.w / 2, y: strip.y + 7 });
  game.hacker.send("USE_ABILITY", { ability: "lockdown", target: "lock_social" });
  const seen = game.developer(1);
  const changes: string[] = [];
  for (let i = 0; i < 3; i++) {
    const c = await seen.next("WORLD_OBJECT_CHANGED");
    changes.push(`${c.kind} ${c.objectId} ${c.on}`);
  }
  assert.deepEqual(changes, ["lock door_break true", "lock door_meeting true", "door door_break false"], "nobody gets crushed");
  game.place(blocker, SPOT.ceo);
  assert.deepEqual(await seen.next("WORLD_OBJECT_CHANGED"), { kind: "door", objectId: "door_meeting", on: false });
  game.placeAt(seen, "door_meeting");
  assert.equal(await seen.rejected("INTERACT_WITH_OBJECT", { objectId: "door_meeting" }), "DOOR_LOCKED");
  game.forward(19_000);
  const reopened = [];
  for (let i = 0; i < 4; i++) reopened.push(await seen.next("WORLD_OBJECT_CHANGED"));
  assert.equal(reopened.filter((c) => c.kind === "door" && c.on).length, 2);
  seen.send("INTERACT_WITH_OBJECT", { objectId: "door_meeting" });
  assert.equal((await seen.next("WORLD_OBJECT_CHANGED")).on, false, "works normally again");
});

test("changed logs mislead meetings, which only show that something was changed", async () => {
  const game = await Game.start(server, 6, { sabotageCooldown: 5 });
  const { hacker } = game;
  const [a, b] = game.developers as [TestClient, TestClient];
  game.ready();
  const { evidence } = game.match;
  evidence.add("access", "public", game.match.clock, "NOC", "{who} entered the NOC", [hacker.you]);
  evidence.add("access", "public", game.match.clock, "CEO Office", "{who} entered the CEO Office", [hacker.you]);
  const secret = evidence.add("witness", "nearby", game.match.clock, "NOC", "private to b", [], [b.you]);
  hacker.send("OPEN_LOGS");
  const { entries } = await hacker.next("LOGS_OPENED");
  assert.ok(!entries.some((e) => e.id === secret.id), "a Hacker does not see what others noticed");
  const [ceo, noc] = entries as [(typeof entries)[0], (typeof entries)[0]];
  hacker.send("TAMPER_LOG", { entryId: noc.id, blameId: a.you });
  await hacker.next("LOGS_OPENED");
  assert.equal(await hacker.rejected("TAMPER_LOG", { entryId: ceo.id, blameId: 0 }), "ON_COOLDOWN");
  game.forward(6000);
  assert.equal(await hacker.rejected("TAMPER_LOG", { entryId: noc.id, blameId: 0 }), "NOT_AVAILABLE", "each record only once");
  assert.equal(await hacker.rejected("TAMPER_LOG", { entryId: ceo.id, blameId: 77 }), "INVALID_TARGET");
  hacker.send("TAMPER_LOG", { entryId: ceo.id, blameId: 0 });
  await hacker.next("LOGS_OPENED");
  const { meeting } = await game.callMeeting(b);
  const texts = meeting.evidence.entries.map((e) => e.text);
  assert.ok(texts.includes(`${game.player(a).nickname} entered the NOC`), texts.join("; "));
  assert.ok(!texts.some((t) => t.includes("CEO Office")));
  assert.ok(texts.includes("private to b"));
  assert.equal(meeting.evidence.tampered, 2);
  assert.ok(!JSON.stringify(meeting).includes("forged"));
  const other = must(game.lastSeen(a, "MEETING_STARTED")).meeting;
  assert.ok(!other.evidence.entries.some((e) => e.text === "private to b"));
  // b shows it to everyone, once.
  b.send("PRESENT_EVIDENCE", { entryId: secret.id });
  assert.equal((await a.next("EVIDENCE_PRESENTED")).entry.text, "private to b");
  assert.equal(await a.rejected("PRESENT_EVIDENCE", { entryId: secret.id }), "NOT_AVAILABLE");
});
