import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "./config/config.js";
import { loadGameData } from "./modules/matches/game-data.js";
import { SessionRegistry } from "./modules/players/session.js";
import { RoomManager } from "./modules/rooms/room-manager.js";
import { RedisStore } from "./modules/storage/redis-store.js";
import { NoStore, type RoomStore } from "./modules/storage/room-store.js";
import { Gateway } from "./networking/gateway.js";
import { MessageRouter } from "./networking/message-router.js";
import { PROTOCOL_VERSION } from "./networking/protocol.js";
import { TICK_MS } from "./shared/rules.js";

/** From dist/src/ up to server/data/. */
export const DATA_FOLDER = new URL("../../data/", import.meta.url);

export interface App {
  http: FastifyInstance;
  rooms: RoomManager;
  /** Starts listening and returns the port. */
  start(): Promise<number>;
  /** Saves every room, says goodbye to the players and stops. */
  stop(): Promise<void>;
}

/** Builds the whole server from its parts. Nothing here runs until start() is called. Tests may bring their own store. */
export async function createApp(config: Config, givenStore?: RoomStore): Promise<App> {
  const http = Fastify({ logger: config.LOG_LEVEL === "silent" ? false : { level: config.LOG_LEVEL } });
  const log = http.log;
  // Not affected by changes to the computer's clock.
  const now = (): number => performance.now();
  const data = loadGameData(DATA_FOLDER);
  const store = givenStore ?? (config.REDIS_URL === "" ? new NoStore() : await RedisStore.connect(config.REDIS_URL, config.REDIS_PREFIX, log));
  const sessions = new SessionRegistry();
  const rooms = new RoomManager(config, data, sessions, store, log);
  const gateway = new Gateway(config, sessions, rooms, new MessageRouter(rooms), log, now);
  gateway.listen(http.server);
  http.get("/health", () => ({ status: "ok", protocol: PROTOCOL_VERSION }));

  const timers: NodeJS.Timeout[] = [];
  return {
    http,
    rooms,
    async start() {
      await rooms.restore(now());
      await http.listen({ host: config.HOST, port: config.PORT });
      timers.push(setInterval(() => rooms.tick(now()), TICK_MS), setInterval(() => rooms.sweep(now()), 1000));
      log.info({ storage: store.name, protocol: PROTOCOL_VERSION }, "ready for players");
      const address = http.server.address();
      return typeof address === "object" && address ? address.port : config.PORT;
    },
    async stop() {
      timers.forEach(clearInterval);
      // Saved first, while everyone still counts as being in their room.
      await rooms.flush(now());
      await gateway.shutdown();
      await http.close();
      await store.close();
    },
  };
}
