export type KillRange = "short" | "normal" | "long";

/** Rules the host can change in the lobby. Durations are in seconds. */
export interface MatchSettings {
  /** 0 picks a number that fits the player count. */
  hackers: number;
  discussionSeconds: number;
  votingSeconds: number;
  /** Emergency button presses per player. Reporting a body is always possible. */
  meetingsPerPlayer: number;
  tasksPerPlayer: number;
  /** How much of all assigned tasks the Developers must finish to win. */
  taskGoalPercent: number;
  killCooldown: number;
  killRange: KillRange;
  sabotageCooldown: number;
  anonymousVotes: boolean;
  /** Hackers win when infected servers are not repaired in time. */
  criticalSabotage: boolean;
}

export const DEFAULT_MATCH_SETTINGS: Readonly<MatchSettings> = {
  hackers: 0,
  discussionSeconds: 45,
  votingSeconds: 30,
  meetingsPerPlayer: 1,
  tasksPerPlayer: 4,
  taskGoalPercent: 100,
  killCooldown: 25,
  killRange: "normal",
  sabotageCooldown: 25,
  anonymousVotes: false,
  criticalSabotage: true,
};

/** Allowed values. The lobby shows the same limits, see scripts/ui/online/match_rules.gd. */
export const SETTING_LIMITS = {
  hackers: [0, 3],
  discussionSeconds: [5, 180],
  votingSeconds: [5, 120],
  meetingsPerPlayer: [0, 5],
  tasksPerPlayer: [1, 8],
  taskGoalPercent: [50, 100],
  killCooldown: [5, 60],
  sabotageCooldown: [5, 60],
} as const;

/** In map pixels. The characters are about 40 px wide. */
export const KILL_RANGES: Readonly<Record<KillRange, number>> = { short: 60, normal: 85, long: 120 };
export const REPORT_RANGE = 130;

/** Fewer than half of the players, otherwise the Hackers would win before the first step. */
export function hackerCount(wanted: number, players: number): number {
  const most = Math.max(1, Math.floor((players - 1) / 2));
  const automatic = players <= 6 ? 1 : 2;
  return Math.min(wanted === 0 ? automatic : wanted, most);
}

/** Lays the wanted changes over the current settings. */
export function withChanges<T extends object>(current: T, changes: { [K in keyof T]?: T[K] | undefined }): T {
  const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  return { ...current, ...given };
}
