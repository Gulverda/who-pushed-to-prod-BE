import { RequestError } from "../../shared/errors.js";
import type { EvidenceEntry, EvidenceKind, EvidenceReport } from "../../shared/match-types.js";

/**
 * Who may read a record:
 * - public: everyone, at any time, at a terminal that shows it
 * - meeting: everyone, once a meeting opens the files
 * - nearby: only the players who were close enough to notice
 */
export type Visibility = "public" | "meeting" | "nearby";

export interface EvidenceRecord {
  id: number;
  kind: EvidenceKind;
  /** Match time in milliseconds. */
  at: number;
  visibility: Visibility;
  /** Player ids for "nearby". */
  noticedBy: number[];
  /** Whom it names, in order. A Hacker can swap a name. */
  who: number[];
  /** "{who}" marks where the names go. */
  template: string;
  room: string;
  /** Server only. Reports say how many records were touched, never which. */
  tampered: "" | "forged" | "deleted";
}

export type StoredEvidence = { records: EvidenceRecord[]; nextId: number; seenUntil: number };

const KEEP = 200;
const TERMINAL_LINES = 40;
const REPORT_LINES = 40;
const EDITOR_LINES = 14;

/**
 * Collects traces of what happens. Records support deduction and never prove anything alone: they say
 * who was somewhere, never what they did there, and nothing in here names a role.
 */
export class EvidenceLog {
  private records: EvidenceRecord[] = [];
  private nextId = 1;
  /** Reports only cover what happened since the last meeting. */
  private seenUntil = 0;

  constructor(private readonly nameOf: (playerId: number) => string) {}

  add(kind: EvidenceKind, visibility: Visibility, clock: number, room: string, template: string, who: number[] = [], noticedBy: number[] = []): EvidenceRecord {
    const record: EvidenceRecord = { id: this.nextId++, kind, at: clock, visibility, noticedBy, who, template, room, tampered: "" };
    this.records.push(record);
    if (this.records.length > KEEP) this.records.shift();
    return record;
  }

  entryFor(record: EvidenceRecord, clock: number): EvidenceEntry {
    const names = record.who.map((id) => this.nameOf(id)).join(", ");
    return {
      id: record.id,
      kind: record.kind,
      secondsAgo: Math.max(0, Math.floor((clock - record.at) / 1000)),
      text: record.template.replace("{who}", () => names),
      personal: record.visibility === "nearby",
    };
  }

  /** Lines for the access log terminals: newest first, unreadable while the database is infected. */
  accessLog(clock: number, corrupted: boolean): { secondsAgo: number; handle: string; room: string }[] {
    return this.records
      .filter((r) => r.kind === "access" && r.tampered !== "deleted")
      .slice(-TERMINAL_LINES)
      .reverse()
      .map((r) => ({
        secondsAgo: Math.floor((clock - r.at) / 1000),
        handle: corrupted ? `#?${((r.id * 40503) % 65536).toString(16)}` : this.nameOf(r.who[0] ?? 0),
        room: corrupted ? "<corrupted>" : r.room,
      }));
  }

  private isVisible(record: EvidenceRecord, playerId: number): boolean {
    return record.visibility !== "nearby" || record.noticedBy.includes(playerId);
  }

  /** The files one player gets in a meeting. */
  reportFor(playerId: number, clock: number, databaseDown: boolean): EvidenceReport {
    const recent = this.records.filter((r) => r.at >= this.seenUntil);
    const readable = recent.filter((r) => r.tampered !== "deleted" && this.isVisible(r, playerId) && !(databaseDown && r.kind === "access"));
    return {
      entries: readable.slice(-REPORT_LINES).reverse().map((r) => this.entryFor(r, clock)),
      tampered: recent.filter((r) => r.tampered !== "").length,
    };
  }

  /** The next report starts from here. */
  closeReport(clock: number): void {
    this.seenUntil = clock;
  }

  /** What a Hacker can edit: recent records that name somebody. */
  editable(clock: number): EvidenceEntry[] {
    return this.records.filter((r) => this.canEdit(r)).slice(-EDITOR_LINES).reverse().map((r) => this.entryFor(r, clock));
  }

  private canEdit(record: EvidenceRecord): boolean {
    return record.visibility !== "nearby" && record.who.length > 0 && record.tampered === "" && record.at >= this.seenUntil;
  }

  /** blameId 0 deletes the record. Otherwise the first name in it is replaced. */
  tamper(recordId: number, blameId: number): void {
    const record = this.records.find((r) => r.id === recordId);
    if (!record || !this.canEdit(record)) throw new RequestError("NOT_AVAILABLE", "That record cannot be changed any more.");
    if (blameId === 0) {
      record.tampered = "deleted";
      return;
    }
    if (record.who.includes(blameId)) throw new RequestError("NOT_AVAILABLE", "That name is already in the record.");
    record.who = [blameId, ...record.who.slice(1)];
    record.tampered = "forged";
  }

  /** A record this player may show to everybody. */
  presentable(recordId: number, playerId: number, clock: number, databaseDown: boolean): EvidenceEntry {
    const entry = this.reportFor(playerId, clock, databaseDown).entries.find((e) => e.id === recordId);
    if (!entry) throw new RequestError("NOT_AVAILABLE", "You do not have that record.");
    return entry;
  }

  store(): StoredEvidence {
    return structuredClone({ records: this.records, nextId: this.nextId, seenUntil: this.seenUntil });
  }

  restore(stored: StoredEvidence): void {
    ({ records: this.records, nextId: this.nextId, seenUntil: this.seenUntil } = structuredClone(stored));
  }
}
