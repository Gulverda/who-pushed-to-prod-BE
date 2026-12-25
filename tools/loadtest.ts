// Fills rooms with simulated players who walk around at full speed, and measures what they receive.
// npm run loadtest -- --clients 10 --rooms 1 --seconds 20 --port 8787
import { parseArgs } from "node:util";
import { DATA_FOLDER } from "../src/app.js";
import { OfficeMap, type Point } from "../src/modules/matches/office-map.js";
import type { ServerMessages } from "../src/networking/protocol.js";
import { TestClient } from "./test-client.js";

const { values } = parseArgs({
  options: {
    clients: { type: "string", default: "10" },
    rooms: { type: "string", default: "1" },
    seconds: { type: "string", default: "20" },
    port: { type: "string", default: "8787" },
    /** A server elsewhere, such as wss://name.onrender.com. Wins over port. */
    url: { type: "string", default: "" },
  },
});
const perRoom = Number(values.clients);
const roomCount = Number(values.rooms);
const seconds = Number(values.seconds);
const server = values.url === "" ? Number(values.port) : values.url;
const map = OfficeMap.load(DATA_FOLDER);
const REPORT_MS = 50;
const STEP = 265 / 20;

const relay: number[] = [];
const roundTrips: number[] = [];
let corrections = 0;
let sent = 0;
let received = 0;

interface Walker {
  client: TestClient;
  at: Point;
  heading: number;
  tick: number;
  sentAt: Map<number, number>;
}

function percentile(list: number[], p: number): string {
  if (list.length === 0) return "no data";
  const sorted = [...list].sort((a, b) => a - b);
  return `${(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0).toFixed(1)} ms`;
}

async function fillRoom(room: number): Promise<Walker[]> {
  const clients: TestClient[] = [];
  let code = "";
  for (let i = 0; i < perRoom; i++) {
    const client = await TestClient.connect(server, `load_${room}_${i}`, i);
    clients.push(client);
    if (i === 0) code = await client.create({ maxPlayers: Math.max(4, perRoom), minPlayers: 4 });
    else await client.join(code);
  }
  clients.slice(1).forEach((c) => c.send("PLAYER_READY"));
  await clients[0]?.roomWhere((r) => r.players.length === perRoom && r.startBlocker === "");
  clients[0]?.send("START_MATCH");
  await Promise.all(
    clients.map(async (c) => {
      await c.next("MATCH_STARTING");
      c.send("MATCH_LOADED");
      await c.next("MATCH_STARTED", 20_000);
    }),
  );
  const walkers = clients.map((client) => {
    const start = client.match?.players.find((p) => p.id === client.you);
    if (!start) throw new Error("no spawn point");
    return { client, at: { x: start.x, y: start.y }, heading: Math.random() * 7, tick: 0, sentAt: new Map<number, number>() };
  });
  const byId = new Map(walkers.map((w) => [w.client.you, w]));
  for (const walker of walkers) {
    walker.client.onMessage = (message) => {
      const now = performance.now();
      if (message.type === "PLAYER_MOVEMENT_UPDATED") {
        for (const [id, tick] of (message.payload as ServerMessages["PLAYER_MOVEMENT_UPDATED"]).moves) {
          received++;
          const at = byId.get(id)?.sentAt.get(tick);
          if (at !== undefined) relay.push(now - at);
        }
      } else if (message.type === "PONG") {
        roundTrips.push(now - (message.payload as ServerMessages["PONG"]).sentAt);
      } else if (message.type === "PLAYER_POSITION_CORRECTED") {
        corrections++;
        const { x, y } = message.payload as ServerMessages["PLAYER_POSITION_CORRECTED"];
        walker.at = { x, y };
      }
    };
  }
  return walkers;
}

function walk(walker: Walker): void {
  walker.tick += 3;
  for (let attempt = 0; attempt < 12; attempt++) {
    const to = { x: walker.at.x + Math.cos(walker.heading) * STEP, y: walker.at.y + Math.sin(walker.heading) * STEP };
    if (!map.isPathBlocked(walker.at, to, [])) {
      walker.at = to;
      break;
    }
    walker.heading = Math.random() * Math.PI * 2;
  }
  walker.sentAt.set(walker.tick, performance.now());
  walker.sentAt.delete(walker.tick - 300);
  walker.client.send("PLAYER_MOVEMENT", { tick: walker.tick, epoch: walker.client.epoch, x: walker.at.x, y: walker.at.y });
  sent++;
  if (walker.tick % 60 === 0) walker.client.send("PING", { sentAt: performance.now() });
}

const walkers = (await Promise.all(Array.from({ length: roomCount }, (_, i) => fillRoom(i)))).flat();
console.log(`${walkers.length} players in ${roomCount} room(s) are walking for ${seconds} s`);
walkers.forEach((w) => (w.client.bytesReceived = 0));
const startedAt = performance.now();
let turn = 0;
while (performance.now() - startedAt < seconds * 1000) {
  walkers.forEach(walk);
  turn++;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, startedAt + turn * REPORT_MS - performance.now())));
}
await new Promise((resolve) => setTimeout(resolve, 500));
const lost = sent * (perRoom - 1) - received - corrections * (perRoom - 1);
const kilobytes = walkers.reduce((sum, w) => sum + w.client.bytesReceived, 0) / walkers.length / seconds / 1024;
const dropped = walkers.filter((w) => w.client.closeCode !== 0).length;
console.log(`movement relayed   median ${percentile(relay, 0.5)}, 95% ${percentile(relay, 0.95)}, 99% ${percentile(relay, 0.99)}, worst ${percentile(relay, 1)}`);
console.log(`round trip         median ${percentile(roundTrips, 0.5)}, 99% ${percentile(roundTrips, 0.99)}`);
console.log(`reports sent       ${sent}, copies received ${received}, missing ${lost}`);
console.log(`corrections        ${corrections}`);
console.log(`download           ${kilobytes.toFixed(1)} KB/s per player`);
console.log(`connections lost   ${dropped}`);
walkers.forEach((w) => w.client.socket.close());
process.exitCode = lost !== 0 || corrections > 0 || dropped > 0 ? 1 : 0;
