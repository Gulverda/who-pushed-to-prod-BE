import { createClient } from "redis";
/** Raise when StoredRoom changes shape. Rooms saved by an older server are then ignored. */
const FORMAT = 1;
/** Rooms are saved again at least every few minutes, so this only cleans up after a crash. */
const TTL_SECONDS = 15 * 60;
/** started() says whether the first connection has succeeded: before that a failure should be final. */
function openClient(url, started) {
    return createClient({
        url,
        disableOfflineQueue: true,
        socket: { connectTimeout: 4000, reconnectStrategy: (retries) => (started() ? Math.min(retries * 200, 5000) : false) },
    });
}
export class RedisStore {
    client;
    prefix;
    log;
    name = "Redis";
    constructor(client, prefix, log) {
        this.client = client;
        this.prefix = prefix;
        this.log = log;
    }
    /** Fails when Redis cannot be reached at start, because the operator asked for it. */
    static async connect(url, prefix, log) {
        let started = false;
        const client = openClient(url, () => started);
        // Later interruptions are survivable: the game runs from memory and saving resumes by itself.
        client.on("error", (error) => log.warn({ error: error.message }, "Redis is not available"));
        await client.connect();
        started = true;
        return new RedisStore(client, prefix, log);
    }
    key(code) {
        return `${this.prefix}room:${code}`;
    }
    async save(room) {
        await this.client.set(this.key(room.code), JSON.stringify({ format: FORMAT, room }), { EX: TTL_SECONDS });
    }
    async remove(code) {
        await this.client.del(this.key(code));
    }
    async loadAll() {
        const rooms = [];
        for await (const keys of this.client.scanIterator({ MATCH: this.key("*"), COUNT: 200 })) {
            for (const key of keys) {
                const text = await this.client.get(key);
                try {
                    const data = JSON.parse(text ?? "");
                    if (data.format === FORMAT)
                        rooms.push(data.room);
                }
                catch {
                    this.log.warn({ key }, "a saved room could not be read and was skipped");
                }
            }
        }
        return rooms;
    }
    async close() {
        if (this.client.isOpen)
            await this.client.close();
    }
}
//# sourceMappingURL=redis-store.js.map