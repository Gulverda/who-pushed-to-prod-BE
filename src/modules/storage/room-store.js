/** Keeps nothing. Rooms live in the server process and end with it. */
export class NoStore {
    name = "memory only";
    async save() { }
    async remove() { }
    async loadAll() {
        return [];
    }
    async close() { }
}
//# sourceMappingURL=room-store.js.map