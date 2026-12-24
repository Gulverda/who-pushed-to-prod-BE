import { z } from "zod";
const int = (fallback, min, max) => z.coerce.number().int().min(min).max(max).default(fallback);
const schema = z.object({
    HOST: z.string().default("0.0.0.0"),
    PORT: int(8787, 0, 65535),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "silent"]).default("info"),
    /** Empty means rooms are kept in memory only and are lost when the server stops. */
    REDIS_URL: z.string().default(""),
    REDIS_PREFIX: z.string().regex(/^[\w:-]+$/).default("wptp:"),
    /** Set to true only behind a reverse proxy that sets X-Forwarded-For itself. */
    TRUST_PROXY: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    MAX_CONNECTIONS: int(1000, 1, 100_000),
    MAX_CONNECTIONS_PER_IP: int(24, 1, 10_000),
    RECONNECT_GRACE_SECONDS: int(60, 1, 3600),
    DEFAULT_MIN_PLAYERS: int(2, 2, 10),
    DEFAULT_MAX_PLAYERS: int(10, 2, 10),
    /** How long clients get to load the map before the match starts without them. */
    LOAD_TIMEOUT_MS: int(15_000, 100, 120_000),
    /** How long the results stay on screen before the room returns to its lobby. */
    RESULTS_MS: int(8_000, 100, 120_000),
});
/** Reads settings from the environment. Throws one readable error that lists every bad value. */
export function loadConfig(env = process.env) {
    const parsed = schema.safeParse(env);
    if (!parsed.success) {
        const lines = parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
        throw new Error(`Invalid configuration:\n${lines.join("\n")}`);
    }
    if (parsed.data.DEFAULT_MIN_PLAYERS > parsed.data.DEFAULT_MAX_PLAYERS) {
        throw new Error("Invalid configuration:\n  DEFAULT_MIN_PLAYERS is larger than DEFAULT_MAX_PLAYERS");
    }
    return parsed.data;
}
//# sourceMappingURL=config.js.map