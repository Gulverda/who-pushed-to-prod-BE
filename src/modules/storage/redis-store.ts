import { createClient } from "redis";
import type { Logger } from "../../utils/logger.js";
import type { StoredRoom } from "../rooms/room.js";
import type { RoomStore } from "./room-store.js";

/** Raise when StoredRoom changes shape. Rooms saved by an older server are then ignored. */
const FORMAT = 2;
/** Rooms are saved again at least every few minutes, so this only cleans up after a crash. */
const TTL_SECONDS = 15 * 60;

/** started() says whether the first connection has succeeded: before that a failure should be final. */
function openClient(url: string, started: () => boolean) {
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 4000, reconnectStrategy: (retries) => (started() ? Math.min(retries * 200, 5000) : false) },
  });
}

export class RedisStore implements RoomStore {
  readonly name = "Redis";

  private constructor(
    private readonly client: ReturnType<typeof openClient>,
    private readonly prefix: string,
    private readonly log: Logger,
  ) {}

  /** Fails when Redis cannot be reached at start, because the operator asked for it. */
  static async connect(url: string, prefix: string, log: Logger): Promise<RedisStore> {
    let started = false;
    const client = openClient(url, () => started);
    // Later interruptions are survivable: the game runs from memory and saving resumes by itself.
    client.on("error", (error: Error) => log.warn({ error: error.message }, "Redis is not available"));
    await client.connect();
    started = true;
    return new RedisStore(client, prefix, log);
  }

  private key(code: string): string {
    return `${this.prefix}room:${code}`;
  }

  async save(room: StoredRoom): Promise<void> {
    await this.client.set(this.key(room.code), JSON.stringify({ format: FORMAT, room }), { EX: TTL_SECONDS });
  }

  async remove(code: string): Promise<void> {
    await this.client.del(this.key(code));
  }

  async loadAll(): Promise<StoredRoom[]> {
    const rooms: StoredRoom[] = [];
    for await (const keys of this.client.scanIterator({ MATCH: this.key("*"), COUNT: 200 })) {
      for (const key of keys) {
        const text = await this.client.get(key);
        try {
          const data = JSON.parse(text ?? "") as { format: number; room: StoredRoom };
          if (data.format === FORMAT) rooms.push(data.room);
        } catch {
          this.log.warn({ key }, "a saved room could not be read and was skipped");
        }
      }
    }
    return rooms;
  }

  async close(): Promise<void> {
    if (this.client.isOpen) await this.client.close();
  }
}
