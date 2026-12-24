import { WebSocket } from "ws";
import { PROTOCOL_VERSION } from "../src/networking/protocol.js";
/** A small protocol client without any game. Used by the tests and the load test. */
export class TestClient {
    socket;
    inbox = [];
    room = null;
    match = null;
    you = 0;
    epoch = 0;
    token = "";
    closeCode = 0;
    bytesReceived = 0;
    onMessage = null;
    nextId = 1;
    waiters = [];
    closed;
    constructor(socket) {
        this.socket = socket;
        this.closed = new Promise((resolve) => {
            socket.on("close", (code) => {
                this.closeCode = code;
                resolve();
            });
        });
        socket.on("error", () => undefined);
        socket.on("message", (data) => {
            const text = data.toString();
            this.bytesReceived += text.length;
            this.accept(JSON.parse(text));
        });
    }
    /** Opens a socket without saying HELLO. */
    static async open(port, path = "/ws") {
        const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
        const client = new TestClient(socket);
        await new Promise((resolve, reject) => {
            socket.once("open", resolve);
            socket.once("error", reject);
        });
        return client;
    }
    static async connect(port, nickname, color = 0, sessionToken = "") {
        const client = await TestClient.open(port);
        client.send("HELLO", { nickname, look: { developer: "kernel", color, accessory: "none" }, sessionToken });
        client.token = (await client.next("WELCOME")).sessionToken;
        return client;
    }
    accept(message) {
        const payload = message.payload;
        if (payload.room)
            this.room = payload.room;
        if (payload.you)
            this.you = payload.you;
        if (message.type === "MATCH_STARTING")
            this.match = message.payload;
        if (payload.epoch !== undefined)
            this.epoch = payload.epoch;
        this.onMessage?.(message);
        const index = this.waiters.findIndex((w) => w.test(message));
        if (index >= 0)
            this.waiters.splice(index, 1)[0]?.done(message);
        else if (message.type !== "PLAYER_MOVEMENT_UPDATED" || !this.onMessage)
            this.inbox.push(message);
    }
    send(type, payload = {}) {
        const id = this.nextId++;
        this.raw(JSON.stringify({ v: PROTOCOL_VERSION, type, id, payload }));
        return id;
    }
    raw(text) {
        this.socket.send(text);
    }
    /** The next message of this type, including ones that already arrived and were not read yet. */
    async next(type, timeoutMs = 3000, where = () => true) {
        const test = (m) => m.type === type && where(m.payload);
        const index = this.inbox.findIndex(test);
        if (index >= 0)
            return this.inbox.splice(index, 1)[0]?.payload;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No ${type} within ${timeoutMs} ms. Unread: ${this.inbox.map((m) => m.type).join(", ")}`)), timeoutMs);
            this.waiters.push({
                test,
                done: (m) => {
                    clearTimeout(timer);
                    resolve(m.payload);
                },
            });
        });
    }
    /** Waits until the room looks as described, now or later. Older states never count. */
    async roomWhere(test, timeoutMs = 3000) {
        const deadline = Date.now() + timeoutMs;
        while (!this.room || !test(this.room)) {
            if (Date.now() > deadline)
                throw new Error(`The room never matched. It is ${JSON.stringify(this.room)}`);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return this.room;
    }
    async rejected(type, payload = {}) {
        this.send(type, payload);
        return (await this.next("REQUEST_REJECTED", 3000, (p) => p.request === type)).code;
    }
    async create(settings = {}) {
        this.send("CREATE_ROOM", settings);
        return (await this.next("ROOM_CREATED")).room.code;
    }
    async join(code) {
        this.send("JOIN_ROOM", { code });
        await this.next("ROOM_JOINED");
        return this;
    }
    /** Pulls the plug without a goodbye, like a lost network. */
    drop() {
        this.socket.terminate();
    }
    async whenClosed() {
        await this.closed;
        return this.closeCode;
    }
}
//# sourceMappingURL=test-client.js.map