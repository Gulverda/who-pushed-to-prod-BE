import { RequestError } from "../../shared/errors.js";
import type { ChatLine, EvidenceEntry, MeetingStage, VoteResult } from "../../shared/match-types.js";

export const SKIP = 0;
const CHAT_LIMIT = 120;

export interface StoredMeeting {
  kind: "report" | "button";
  callerId: number;
  victimId: number;
  room: string;
  stage: MeetingStage;
  votes: [number, number][];
  chat: ChatLine[];
  presented: { playerId: number; entry: EvidenceEntry }[];
  result: VoteResult | null;
}

/** Counts votes. A removal needs more votes than any other choice, skipping included. */
export function countVotes(votes: ReadonlyMap<number, number>, anonymous: boolean): VoteResult {
  const counts = new Map<number, number>();
  for (const target of votes.values()) counts.set(target, (counts.get(target) ?? 0) + 1);
  const tally = [...counts].map(([targetId, amount]) => ({ targetId, votes: amount })).sort((a, b) => b.votes - a.votes || a.targetId - b.targetId);
  const ballots = anonymous ? [] : [...votes].map(([voterId, targetId]) => ({ voterId, targetId }));
  const [first, second] = tally;
  if (!first) return { eliminatedId: 0, outcome: "NO_VOTES", tally, ballots };
  if (second && second.votes === first.votes) return { eliminatedId: 0, outcome: "TIE", tally, ballots };
  if (first.targetId === SKIP) return { eliminatedId: 0, outcome: "SKIPPED", tally, ballots };
  return { eliminatedId: first.targetId, outcome: "ELIMINATED", tally, ballots };
}

/** One meeting from the alarm to the result. Timing belongs to MatchFlow. */
export class Meeting {
  stage: MeetingStage = "discussion";
  result: VoteResult | null = null;
  readonly votes = new Map<number, number>();
  readonly chat: ChatLine[] = [];
  readonly presented: { playerId: number; entry: EvidenceEntry }[] = [];
  private nextLine = 1;

  constructor(
    readonly kind: "report" | "button",
    readonly callerId: number,
    readonly victimId: number,
    readonly room: string,
  ) {}

  castVote(voterId: number, targetId: number, isEligible: (id: number) => boolean): void {
    if (this.stage !== "voting") throw new RequestError("WRONG_STATE", "Voting is not open.");
    if (!isEligible(voterId)) throw new RequestError("NOT_ALIVE", "Eliminated players cannot vote.");
    if (this.votes.has(voterId)) throw new RequestError("ALREADY_VOTED", "You have already voted.");
    if (targetId !== SKIP && !isEligible(targetId)) throw new RequestError("INVALID_TARGET", "You cannot vote for that player.");
    this.votes.set(voterId, targetId);
  }

  /** Somebody left. Their vote and the votes for them no longer count. */
  forget(playerId: number): void {
    if (this.stage === "result") return;
    this.votes.delete(playerId);
    for (const [voter, target] of this.votes) if (target === playerId) this.votes.delete(voter);
  }

  finish(anonymous: boolean): VoteResult {
    this.stage = "result";
    this.result = countVotes(this.votes, anonymous);
    return this.result;
  }

  say(playerId: number, text: string, ghost: boolean): ChatLine {
    const line: ChatLine = { id: this.nextLine++, playerId, text, ghost };
    this.chat.push(line);
    if (this.chat.length > CHAT_LIMIT) this.chat.shift();
    return line;
  }

  present(playerId: number, entry: EvidenceEntry): void {
    if (this.presented.some((p) => p.entry.id === entry.id)) throw new RequestError("NOT_AVAILABLE", "That is already on the table.");
    this.presented.push({ playerId, entry });
  }

  store(): StoredMeeting {
    const { kind, callerId, victimId, room, stage, chat, presented, result } = this;
    return structuredClone({ kind, callerId, victimId, room, stage, votes: [...this.votes], chat, presented, result });
  }

  static restore(stored: StoredMeeting): Meeting {
    const meeting = new Meeting(stored.kind, stored.callerId, stored.victimId, stored.room);
    meeting.stage = stored.stage;
    meeting.result = stored.result;
    for (const [voter, target] of stored.votes) meeting.votes.set(voter, target);
    meeting.chat.push(...structuredClone(stored.chat));
    meeting.presented.push(...structuredClone(stored.presented));
    meeting.nextLine = (stored.chat.at(-1)?.id ?? 0) + 1;
    return meeting;
  }
}

/** Plain text only: no control or invisible formatting characters, and never empty. */
export function cleanChat(raw: string): string {
  return [...raw.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim()].slice(0, 160).join("");
}
