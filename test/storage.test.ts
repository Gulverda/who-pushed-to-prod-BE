import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { TestClient } from "../tools/test-client.js";
import { FAST, fillRoom, must, pause, startMatch } from "./helpers.js";

const url = process.env["TEST_REDIS_URL"] ?? "";
const skip = url === "" && "set TEST_REDIS_URL to run this";
const entry = fileURLToPath(new URL("../src/server.js", import.meta.url));
const PORT = 18787;
let running: ChildProcess | null = null;
after(() => running?.kill("SIGKILL"));

/** A separate process, so it can really be killed. */
async function boot(prefix: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, ...FAST, PORT: String(PORT), HOST: "127.0.0.1", REDIS_URL: url, REDIS_PREFIX: prefix, LOG_LEVEL: "warn" }, stdio: "inherit" });
  running = child;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)) return child;
    await pause(50);
  }
  throw new Error("the server did not start");
}

for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  test(`a running match survives ${signal === "SIGTERM" ? "a restart" : "a crash"} with Redis`, { skip }, async () => {
    const prefix = `wptp-test-${process.pid}-${signal}:`;
    const first = await boot(prefix);
    const everyone = await fillRoom(PORT, 4);
    const [host, guest] = everyone as [TestClient, TestClient];
    await startMatch(everyone);
    const at = must(must(guest.match).players.find((p) => p.id === guest.you));
    guest.send("PLAYER_MOVEMENT", { tick: 3, epoch: 0, x: at.x + 11, y: at.y });
    await pause(1300);
    first.kill(signal);
    if (signal === "SIGTERM") await host.next("SERVER_SHUTDOWN");
    await once(first, "exit");
    const second = await boot(prefix);
    const back = await TestClient.connect(PORT, "x", 0, guest.token);
    assert.equal((await back.next("ROOM_JOINED")).you, guest.you);
    const state = await back.next("MATCH_STARTING");
    assert.equal(state.matchId, guest.match?.matchId);
    assert.equal(must(state.players.find((p) => p.id === guest.you)).x, at.x + 11);
    const hostBack = await TestClient.connect(PORT, "x", 0, host.token);
    await hostBack.next("ROOM_JOINED");
    await back.roomWhere((r) => r.players.filter((p) => p.connected).length === 2);
    back.send("LEAVE_ROOM");
    hostBack.send("LEAVE_ROOM");
    await hostBack.next("ROOM_LEFT");
    second.kill("SIGTERM");
    await once(second, "exit");
  });
}

test("the server refuses to start when Redis was asked for and is missing", async () => {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, PORT: "0", REDIS_URL: "redis://127.0.0.1:1" }, stdio: "ignore" });
  const [code] = (await once(child, "exit")) as [number];
  assert.equal(code, 1);
});
