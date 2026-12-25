import { z } from "zod";

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: int(8787, 0, 65535),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "silent"]).default("info"),
  /** Empty means rooms are kept in memory only and are lost when the server stops. */
  REDIS_URL: z.string().default(""),
  REDIS_PREFIX: z.string().regex(/^[\w:-]+$/).default("wptp:"),
  /** Set to true only behind a reverse proxy that sets X-Forwarded-For itself. */
  TRUST_PROXY: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  /** Header in which the host puts the player's own address, such as cf-connecting-ip on Render. Wins over TRUST_PROXY. */
  CLIENT_IP_HEADER: z.string().regex(/^[A-Za-z0-9-]*$/).default("").transform((v) => v.toLowerCase()),
  MAX_CONNECTIONS: int(1000, 1, 100_000),
  MAX_CONNECTIONS_PER_IP: int(24, 1, 10_000),
  RECONNECT_GRACE_SECONDS: int(60, 1, 3600),
  /** The lowest minimum a host may choose. Below 4 a match is only useful for trying things out. */
  LOWEST_MIN_PLAYERS: int(4, 2, 10),
  DEFAULT_MIN_PLAYERS: int(4, 2, 10),
  DEFAULT_MAX_PLAYERS: int(10, 2, 10),
  /** How long clients get to load the map before the match starts without them. */
  LOAD_TIMEOUT_MS: int(15_000, 100, 120_000),
  /** How long everyone looks at their secret role before the match runs. */
  ROLE_REVEAL_MS: int(7_000, 50, 60_000),
  /** How long the result of a vote stays on screen. */
  VOTE_RESULT_MS: int(7_000, 50, 60_000),
  /** How long the results stay on screen before the room returns to its lobby. */
  RESULTS_MS: int(25_000, 100, 120_000),
});

export type Config = z.infer<typeof schema>;

/** Reads settings from the environment. Throws one readable error that lists every bad value. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n${lines.join("\n")}`);
  }
  if (parsed.data.DEFAULT_MIN_PLAYERS > parsed.data.DEFAULT_MAX_PLAYERS) {
    throw new Error("Invalid configuration:\n  DEFAULT_MIN_PLAYERS is larger than DEFAULT_MAX_PLAYERS");
  }
  if (parsed.data.DEFAULT_MIN_PLAYERS < parsed.data.LOWEST_MIN_PLAYERS) {
    throw new Error("Invalid configuration:\n  DEFAULT_MIN_PLAYERS is smaller than LOWEST_MIN_PLAYERS");
  }
  return parsed.data;
}
