import type { App } from "../src/app.js";
import type { Match, MatchPlayer } from "../src/modules/matches/match.js";
import type { Point } from "../src/modules/matches/office-map.js";
import type { RunningMatch } from "../src/modules/rooms/room.js";
import type { ServerMessages, ServerMessageType } from "../src/networking/protocol.js";
import type { TestClient } from "../tools/test-client.js";
import { fillRoom, must, pause, startMatch, type Running } from "./helpers.js";

/** Places on the map that the tests use, in pixels. All are free floor. */
export const SPOT = {
  /** Two places in the Break Room, far from the Meeting Room and out of its view. */
  breakRoom: { x: 30 * 32, y: 70 * 32 },
  nearBreakRoom: { x: 30 * 32 + 50, y: 70 * 32 },
  ceo: { x: 86 * 32, y: 44 * 32 },
};

/**
 * A real match with real connections. Players act only through their own socket. The test reaches into
 * the server for two things: to put people somewhere without walking there, and to let time pass.
 */
export class Game {
  private constructor(
    readonly app: App,
    readonly port: number,
    readonly clients: TestClient[],
    readonly running: RunningMatch,
  ) {}

  static async start({ app, port }: Running, players = 4, settings: object = {}): Promise<Game> {
    const clients = await fillRoom(port, players, settings);
    for (const client of clients) client.keepTranscript = true;
    await startMatch(clients);
    return new Game(app, port, clients, must(app.rooms.find(must(clients[0]?.room).code)?.running));
  }

  get match(): Match {
    return this.running.match;
  }

  get hackers(): TestClient[] {
    return this.clients.filter((c) => c.me?.role === "hacker");
  }

  get developers(): TestClient[] {
    return this.clients.filter((c) => c.me?.role === "developer");
  }

  get hacker(): TestClient {
    return must(this.hackers[0]);
  }

  developer(index = 0): TestClient {
    return must(this.developers[index]);
  }

  player(client: TestClient): MatchPlayer {
    return must(this.match.players.get(client.you));
  }

  place(client: TestClient, at: Point): void {
    Object.assign(this.player(client), { x: at.x, y: at.y, lastTick: -1 });
  }

  /** Puts the player right in front of an object. */
  placeAt(client: TestClient, objectId: string): void {
    const { map } = this.match.data;
    const object = must(map.objects.get(objectId));
    const { x, y, w, h } = object.area;
    const candidates = [20, 30, 40, 50].flatMap((d) => [
      { x: x + w / 2, y: y + h + d }, { x: x - d, y: y + h / 2 }, { x: x + w + d, y: y + h / 2 }, { x: x + w / 2, y: y - d },
    ]);
    this.place(client, must(candidates.find((p) => !map.isBlocked(p, []) && map.inReach(object, p))));
  }

  forward(ms: number): void {
    this.running.flow.fastForward(ms, performance.now());
  }

  /** Lets every opening wait and cooldown run out. */
  ready(): void {
    this.forward(61_000);
  }

  /** The hacker takes out a victim in a place nobody else can see. */
  async eliminate(victim: TestClient, hacker = this.hacker): Promise<void> {
    this.place(victim, SPOT.breakRoom);
    this.place(hacker, SPOT.nearBreakRoom);
    hacker.send("ELIMINATE_PLAYER", { targetId: victim.you });
    await victim.next("PRIVATE_STATE", 3000, (p) => !p.you.alive);
  }

  async callMeeting(caller: TestClient): Promise<ServerMessages["MEETING_STARTED"]> {
    this.placeAt(caller, "meeting_button");
    caller.send("INTERACT_WITH_OBJECT", { objectId: "meeting_button" });
    await this.all("MEETING_STARTED", [caller], false);
    return must(this.lastSeen(caller, "MEETING_STARTED"));
  }

  async startVoting(): Promise<void> {
    this.forward(181_000);
    await this.all("VOTING_STARTED");
  }

  /** Votes for the listed target. Players without an entry do not vote. */
  async vote(votes: [TestClient, number][]): Promise<ServerMessages["VOTING_ENDED"]["result"]> {
    for (const [voter, targetId] of votes) voter.send("CAST_VOTE", { targetId });
    await pause(80);
    if (this.running.flow.meeting?.stage === "voting") this.forward(121_000);
    const [first] = await this.all("VOTING_ENDED");
    return must(first).result;
  }

  /** Waits until all of these clients received the message. */
  async all<T extends ServerMessageType>(type: T, clients = this.clients, take = true): Promise<ServerMessages[T][]> {
    if (take) return Promise.all(clients.map((c) => c.next(type)));
    await Promise.all(clients.map((c) => this.arrived(c, type)));
    return [];
  }

  private async arrived(client: TestClient, type: ServerMessageType): Promise<void> {
    for (let i = 0; i < 300 && !client.inbox.some((m) => m.type === type); i++) await pause(10);
  }

  lastSeen<T extends ServerMessageType>(client: TestClient, type: T): ServerMessages[T] | null {
    return (client.inbox.filter((m) => m.type === type).at(-1)?.payload ?? null) as ServerMessages[T] | null;
  }

  /** Works through the player's next open task like a perfect mini-game would. */
  async doTask(client: TestClient): Promise<void> {
    const task = must(this.match.tasks.of(client.you).find((t) => !t.done));
    this.placeAt(client, task.station);
    client.send("INTERACT_WITH_OBJECT", { objectId: task.station });
    const granted = await client.next("INTERACTION_GRANTED");
    if (granted.task?.id !== task.id) throw new Error(`opened ${granted.task?.id ?? granted.use} instead of ${task.id}`);
    for (;;) {
      client.send("SUBMIT_TASK", { taskId: task.id, answer: this.match.tasks.solution(task.id) });
      const { verdict } = await client.next("TASK_JUDGED");
      if (verdict.status === "wrong") throw new Error(`refused the right answer: ${verdict.message}`);
      if (verdict.status === "done") return;
    }
  }

  async repair(client: TestClient, objectId: string): Promise<void> {
    this.placeAt(client, objectId);
    client.send("INTERACT_WITH_OBJECT", { objectId });
    const { task } = await client.next("INTERACTION_GRANTED");
    if (!task?.repair) throw new Error("nothing to repair here");
    for (;;) {
      client.send("SUBMIT_TASK", { taskId: task.id, answer: this.match.sabotage.solution(client.you) });
      const { verdict } = await client.next("TASK_JUDGED");
      if (verdict.status === "wrong") throw new Error(`refused the right answer: ${verdict.message}`);
      if (verdict.status === "done") return;
    }
  }
}
