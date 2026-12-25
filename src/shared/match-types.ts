import type { Look } from "./room-types.js";

export type Role = "developer" | "hacker";
export type AbilityId = "malware" | "cicd" | "lockdown" | "logs";
export const ABILITIES: readonly AbilityId[] = ["malware", "cicd", "lockdown", "logs"];

export type Winner = "developers" | "hackers" | "nobody";
export type EndReason = "TASKS_DONE" | "HACKERS_REMOVED" | "HACKERS_OUTNUMBER" | "CRITICAL_FAILURE" | "HOST_ENDED";

/** What a player may know about one of their tasks. The solution is never in here. */
export interface TaskSummary {
  id: string;
  kind: string;
  title: string;
  description: string;
  objective: string;
  repair: boolean;
  points: number;
  earned: number;
  station: string;
  room: string;
  mistakes: number;
  done: boolean;
}

export interface TeamProgress {
  done: number;
  /** How many tasks the team needs, after the host's percentage. */
  total: number;
  percent: number;
}

/** Tools of a Hacker. Only ever part of that Hacker's own PrivateState. */
export interface HackerState {
  /** The other Hackers. */
  teammates: number[];
  killReadyMs: number;
  killRange: number;
  abilities: { id: AbilityId; readyMs: number }[];
  /** Places where standing at a terminal looks like work. Nothing can be completed there. */
  cover: { title: string; station: string; room: string }[];
}

/** Everything one player knows about themselves. Sent to its owner and to nobody else. */
export interface PrivateState {
  role: Role;
  alive: boolean;
  meetingsLeft: number;
  tasks: TaskSummary[];
  hacker: HackerState | null;
}

/** A sabotage as every player sees it. Who started it is not part of it, on purpose. */
export interface PublicSabotage {
  id: string;
  type: "malware" | "cicd" | "lockdown";
  target: string;
  critical: boolean;
  remainingMs: number;
  doors: string[];
}

export interface PublicBody {
  bodyId: number;
  playerId: number;
  nickname: string;
  look: Look;
  x: number;
  y: number;
}

export type EvidenceKind = "access" | "computer" | "camera" | "deploy" | "sabotage" | "witness";

/** One line of evidence, already filtered and worded for the player who receives it. */
export interface EvidenceEntry {
  id: number;
  kind: EvidenceKind;
  secondsAgo: number;
  text: string;
  /** Only this player knows it, until they present it in a meeting. */
  personal: boolean;
}

export interface EvidenceReport {
  entries: EvidenceEntry[];
  /** Records that somebody deleted or changed since the last meeting. Which ones is not said. */
  tampered: number;
}

export interface ChatLine {
  id: number;
  playerId: number;
  text: string;
  /** Written by an eliminated player. The living never receive these. */
  ghost: boolean;
}

export interface VoteResult {
  /** 0 when nobody was removed. */
  eliminatedId: number;
  outcome: "ELIMINATED" | "TIE" | "SKIPPED" | "NO_VOTES";
  /** Votes per player id. Key 0 counts the skipped votes. */
  tally: { targetId: number; votes: number }[];
  /** Who voted for whom. Empty when votes are anonymous. */
  ballots: { voterId: number; targetId: number }[];
}

export type MeetingStage = "discussion" | "voting" | "result";

export interface MeetingView {
  kind: "report" | "button";
  callerId: number;
  /** The reported player, or 0. */
  victimId: number;
  room: string;
  stage: MeetingStage;
  endsInMs: number;
  /** Everyone who was dealt a role, also those who have left. */
  players: { id: number; nickname: string; look: Look; alive: boolean; voted: boolean }[];
  /** Which player this viewer voted for, 0 for skip, or null. */
  yourVote: number | null;
  chat: ChatLine[];
  presented: { playerId: number; entry: EvidenceEntry }[];
  evidence: EvidenceReport;
  result: VoteResult | null;
}

export interface MatchResult {
  matchId: string;
  winner: Winner;
  reason: EndReason;
  durationMs: number;
  returnToLobbyMs: number;
  tasks: TeamProgress;
  stats: MatchStats;
  /** Roles are revealed here for the first time. */
  players: { id: number; nickname: string; look: Look; role: Role; alive: boolean; left: boolean; tasksDone: number; repairs: number; eliminations: number }[];
}

export interface MatchStats {
  eliminations: number;
  votedOut: number;
  meetings: number;
  sabotages: number;
  repairs: number;
}
