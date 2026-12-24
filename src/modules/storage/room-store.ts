import type { StoredRoom } from "../rooms/room.js";

/** Where copies of rooms are kept so they survive a restart. The running game never reads from it. */
export interface RoomStore {
  readonly name: string;
  save(room: StoredRoom): Promise<void>;
  remove(code: string): Promise<void>;
  loadAll(): Promise<StoredRoom[]>;
  close(): Promise<void>;
}

/** Keeps nothing. Rooms live in the server process and end with it. */
export class NoStore implements RoomStore {
  readonly name = "memory only";
  async save(): Promise<void> {}
  async remove(): Promise<void> {}
  async loadAll(): Promise<StoredRoom[]> {
    return [];
  }
  async close(): Promise<void> {}
}
