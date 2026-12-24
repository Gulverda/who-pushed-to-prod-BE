import { after } from "node:test";
import { createApp, type App } from "../src/app.js";
import { loadConfig } from "../src/config/config.js";
import { TestClient } from "../tools/test-client.js";

export interface Running {
  app: App;
  port: number;
}

/** A real server on a free port. It stops by itself when the test file ends. */
export async function startServer(env: Record<string, string> = {}): Promise<Running> {
  const app = await createApp(loadConfig({ HOST: "127.0.0.1", PORT: "0", LOG_LEVEL: "silent", MAX_CONNECTIONS_PER_IP: "200", ...env }));
  const port = await app.start();
  after(() => app.stop().catch(() => undefined));
  return { app, port };
}

/** A room with this many connected players. The first one is the host. */
export async function fillRoom(port: number, count: number, settings: object = {}): Promise<TestClient[]> {
  const host = await TestClient.connect(port, "player");
  const code = await host.create(settings);
  const clients = [host];
  for (let i = 1; i < count; i++) clients.push(await (await TestClient.connect(port, "player")).join(code));
  await Promise.all(clients.map((c) => c.roomWhere((r) => r.players.length === count)));
  return clients;
}

export async function startMatch(clients: TestClient[]): Promise<void> {
  const [host, ...guests] = clients;
  for (const guest of guests) guest.send("PLAYER_READY");
  await host?.roomWhere((r) => r.startBlocker === "");
  host?.send("START_MATCH");
  await Promise.all(
    clients.map(async (client) => {
      await client.next("MATCH_STARTING");
      client.send("MATCH_LOADED");
      await client.next("MATCH_STARTED");
    }),
  );
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};
