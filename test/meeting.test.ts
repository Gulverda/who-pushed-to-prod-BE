import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanChat, countVotes } from "../src/modules/matches/meeting.js";
import { Game, SPOT } from "./game.js";
import { must, pause, startServer } from "./helpers.js";
import { TestClient } from "../tools/test-client.js";

const server = await startServer();

test("votes are counted fairly", () => {
  const count = (votes: [number, number][]) => {
    const { outcome, eliminatedId } = countVotes(new Map(votes), false);
    return `${outcome} ${eliminatedId}`;
  };
  assert.equal(count([[1, 3], [2, 3], [3, 1]]), "ELIMINATED 3");
  assert.equal(count([[1, 3], [2, 1]]), "TIE 0");
  assert.equal(count([[1, 0], [2, 0], [3, 1]]), "SKIPPED 0");
  assert.equal(count([[1, 0], [2, 3]]), "TIE 0", "skipping ties with a name");
  assert.equal(count([]), "NO_VOTES 0");
  assert.deepEqual(countVotes(new Map([[1, 2]]), true).ballots, []);
  assert.equal(cleanChat("  hi\n\u202Ethere\u0000 "), "hi there");
  assert.equal([...cleanChat("ა".repeat(500))].length, 160);
});

test("reporting a body: only nearby, only alive, only once, and it starts one meeting for all", async () => {
  const game = await Game.start(server, 6);
  game.ready();
  const [victim, finder, far] = game.developers as [TestClient, TestClient, TestClient];
  await game.eliminate(victim);
  const { body } = await victim.next("PLAYER_ELIMINATED");
  assert.equal(await far.rejected("REPORT_BODY", { bodyId: body.bodyId }), "TOO_FAR");
  assert.equal(await finder.rejected("REPORT_BODY", { bodyId: 99 }), "TOO_FAR");
  game.place(finder, SPOT.nearBreakRoom);
  // The finder and the Hacker report in the same moment, and somebody presses the button as well.
  game.placeAt(far, "meeting_button");
  finder.send("REPORT_BODY", { bodyId: body.bodyId });
  game.hacker.send("REPORT_BODY", { bodyId: body.bodyId });
  far.send("INTERACT_WITH_OBJECT", { objectId: "meeting_button" });
  const views = await game.all("MEETING_STARTED");
  await pause(50);
  assert.equal(game.match.stats.meetings, 1);
  const { meeting } = must(views[0]);
  assert.equal(meeting.kind, "report");
  assert.equal(meeting.victimId, victim.you);
  assert.equal(meeting.room, "Break Room");
  assert.deepEqual(meeting.players.filter((p) => !p.alive).map((p) => p.id), [victim.you]);
  assert.equal(new Set(must(views[0]).players.map((p) => `${p.x},${p.y}`)).size, 6, "everyone has a seat");
  assert.equal(game.clients[3]?.room?.state, "EMERGENCY_MEETING");
  assert.equal(game.match.bodies.length, 0);
  assert.equal(await finder.rejected("REPORT_BODY", { bodyId: body.bodyId }), "WRONG_STATE");
});

test("during a meeting nobody moves, works, sabotages or kills", async () => {
  const game = await Game.start(server, 5);
  game.ready();
  const caller = game.developer();
  await game.callMeeting(caller);
  const at = { ...game.player(caller) };
  caller.send("PLAYER_MOVEMENT", { tick: 5000, epoch: at.epoch, x: at.x + 4, y: at.y });
  assert.equal(await caller.rejected("INTERACT_WITH_OBJECT", { objectId: "door_meeting" }), "WRONG_STATE");
  assert.equal(await game.hacker.rejected("ELIMINATE_PLAYER", { targetId: caller.you }), "WRONG_STATE");
  assert.equal(await game.hacker.rejected("USE_ABILITY", { ability: "cicd", target: "cicd" }), "WRONG_STATE");
  assert.equal(await caller.rejected("CAST_VOTE", { targetId: 0 }), "WRONG_STATE", "voting is not open yet");
  assert.equal(game.player(caller).x, at.x);
  const { clock } = game.match;
  game.forward(1000);
  assert.equal(game.match.clock, clock, "cooldowns stand still");
});

test("the button has a limit per player and a pause between meetings", async () => {
  const game = await Game.start(server, 5, { meetingsPerPlayer: 1 });
  const caller = game.developer();
  game.placeAt(caller, "meeting_button");
  assert.equal(await caller.rejected("INTERACT_WITH_OBJECT", { objectId: "meeting_button" }), "ON_COOLDOWN");
  game.ready();
  await game.callMeeting(caller);
  await game.all("MEETING_STARTED");
  await game.startVoting();
  assert.equal((await game.vote([])).outcome, "NO_VOTES");
  await game.all("MATCH_RESUMED");
  game.ready();
  game.placeAt(caller, "meeting_button");
  assert.equal(await caller.rejected("INTERACT_WITH_OBJECT", { objectId: "meeting_button" }), "NOT_AVAILABLE");
  assert.equal(caller.me?.meetingsLeft, 0);
  await game.callMeeting(game.developer(1));
});

test("discussion ends by its timer, voting by its timer or when everybody voted", async () => {
  const game = await Game.start(server, 5, { discussionSeconds: 45, votingSeconds: 30 });
  game.ready();
  const { meeting } = await game.callMeeting(game.developer());
  assert.ok(meeting.endsInMs > 44_000 && meeting.endsInMs <= 45_000);
  game.forward(44_000);
  await pause(60);
  assert.equal(game.clients[0]?.room?.state, "EMERGENCY_MEETING");
  game.forward(1000);
  assert.equal(must((await game.all("VOTING_STARTED"))[0]).endsInMs, 30_000);
  const [a, b, c, d, e] = game.clients as [TestClient, TestClient, TestClient, TestClient, TestClient];
  a.send("CAST_VOTE", { targetId: b.you });
  const cast = await e.next("VOTE_CAST");
  assert.deepEqual(cast, { playerId: a.you }, "who voted, but not for whom");
  assert.equal(await a.rejected("CAST_VOTE", { targetId: 0 }), "ALREADY_VOTED");
  assert.equal(await b.rejected("CAST_VOTE", { targetId: 99 }), "INVALID_TARGET");
  for (const client of [b, c, d, e]) client.send("CAST_VOTE", { targetId: 0 });
  const [ended] = await game.all("VOTING_ENDED");
  assert.equal(must(ended).result.outcome, "SKIPPED");
  assert.deepEqual(must(ended).result.tally, [{ targetId: 0, votes: 4 }, { targetId: b.you, votes: 1 }]);
  assert.equal(must(ended).result.ballots.length, 5);
  assert.notEqual(await a.rejected("CAST_VOTE", { targetId: 0 }), "", "too late");
  await game.all("MATCH_RESUMED");
  assert.equal(game.match.living.length, 5);
});

test("a tie removes nobody", async () => {
  const game = await Game.start(server, 5);
  game.ready();
  await game.callMeeting(game.developer());
  await game.startVoting();
  const [a, b, c, d] = game.clients as [TestClient, TestClient, TestClient, TestClient];
  const result = await game.vote([[a, b.you], [b, a.you], [c, b.you], [d, a.you]]);
  assert.deepEqual([result.outcome, result.eliminatedId], ["TIE", 0]);
  await game.all("MATCH_RESUMED");
  assert.equal(game.match.living.length, 5);
});

test("a removed player is out, their role stays secret, and votes can be anonymous", async () => {
  const game = await Game.start(server, 6, { anonymousVotes: true });
  game.ready();
  const [target, a, b] = game.developers as [TestClient, TestClient, TestClient];
  await game.callMeeting(a);
  await game.startVoting();
  const result = await game.vote([[a, target.you], [b, target.you], [game.hacker, target.you], [target, a.you]]);
  assert.deepEqual([result.outcome, result.eliminatedId, result.ballots], ["ELIMINATED", target.you, []]);
  await game.all("MATCH_RESUMED");
  await pause(40);
  assert.equal(target.me?.alive, false);
  assert.ok(!a.transcript.join("").includes("\"role\":\"hacker\""));
  assert.equal(game.match.tasks.of(a.you).length, 4, "nobody gets new work, which would tell that a Developer was removed");
  assert.equal(await target.rejected("INTERACT_WITH_OBJECT", { objectId: "door_meeting" }), "NOT_ALIVE");
  game.ready();
  assert.equal(game.match.bodies.length, 0, "there is nothing to report");
});

test("chat: the living and the eliminated are apart, and only in meetings", async () => {
  const game = await Game.start(server, 6);
  game.ready();
  const [ghost, a, b] = game.developers as [TestClient, TestClient, TestClient];
  assert.equal(await a.rejected("SEND_CHAT", { text: "hello?" }), "WRONG_STATE");
  await game.eliminate(ghost);
  await game.callMeeting(a);
  a.send("SEND_CHAT", { text: "where was everyone?" });
  assert.equal((await b.next("CHAT_MESSAGE")).line.text, "where was everyone?");
  assert.equal((await ghost.next("CHAT_MESSAGE")).line.ghost, false);
  ghost.send("SEND_CHAT", { text: "it was them!" });
  assert.equal((await ghost.next("CHAT_MESSAGE")).line.ghost, true);
  assert.equal(await a.rejected("SEND_CHAT", { text: "again" }), "RATE_LIMITED");
  await pause(60);
  for (const living of [a, b, game.hacker]) assert.ok(!living.transcript.join("").includes("it was them!"));
});

test("a player who reconnects in the middle of a vote gets everything back, and no ghost chat", async () => {
  const game = await Game.start(server, 6);
  game.ready();
  const [ghost, a, b] = game.developers as [TestClient, TestClient, TestClient];
  await game.eliminate(ghost);
  await game.callMeeting(a);
  b.send("SEND_CHAT", { text: "hm" });
  ghost.send("SEND_CHAT", { text: "boo" });
  await game.startVoting();
  b.send("CAST_VOTE", { targetId: a.you });
  await a.next("VOTE_CAST");
  b.drop();
  const back = await TestClient.connect(server.port, "x", 0, b.token);
  const state = await back.next("MATCH_STARTING");
  assert.equal(state.phase, "VOTING");
  assert.equal(state.you?.role, "developer");
  const meeting = must(state.meeting);
  assert.equal(meeting.stage, "voting");
  assert.equal(meeting.yourVote, a.you);
  assert.deepEqual(meeting.chat.map((l) => l.text), ["hm"]);
  assert.deepEqual(state.eliminated, [ghost.you]);
  assert.equal(await back.rejected("CAST_VOTE", { targetId: 0 }), "ALREADY_VOTED", "reconnecting gives no second vote");
});
