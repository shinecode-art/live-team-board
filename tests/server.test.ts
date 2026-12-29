// Real connections to a real server on a free port, with a database that lives in memory or a temporary folder.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import { MAX_PEOPLE } from "../server/live.ts";
import { CLOSED, type ClientMessage, type Op, type ServerMessage } from "../shared/board.ts";

async function start(database = ":memory:") {
  const app = createApp({ database, pages: "no-such-folder" });
  await new Promise<void>((done) => app.server.listen(0, "127.0.0.1", done));
  const host = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const create = async () => ((await (await fetch(`http://${host}/api/boards`, { method: "POST" })).json()) as { id: string }).id;
  return { ...app, host, create };
}

async function serve(t: TestContext) {
  const app = await start();
  t.after(app.close);
  return app;
}

class Visitor {
  waiting: ServerMessage[] = [];
  wake = () => {};
  closed: Promise<number>;
  socket: WebSocket;
  constructor(host: string, board: string, origin?: string) {
    this.socket = new WebSocket(`ws://${host}/api/boards/${board}/live`, { origin });
    this.socket.on("message", (data) => {
      this.waiting.push(JSON.parse(data.toString()));
      this.wake();
    });
    this.closed = new Promise((done) => {
      this.socket.on("close", done);
      this.socket.on("error", () => done(0));
    });
  }
  static async join(host: string, board: string, name: string) {
    const v = new Visitor(host, board);
    await new Promise((done) => v.socket.once("open", done));
    v.send({ type: "hello", name });
    const welcome = await v.next("welcome");
    return Object.assign(v, { welcome });
  }
  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message));
  }
  op(id: string, op: Op) {
    this.send({ type: "op", id, op });
  }
  /** Waits for the next message of a type, skipping others. */
  async next<T extends ServerMessage["type"]>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
    const limit = AbortSignal.timeout(3000);
    for (;;) {
      const message = this.waiting.shift();
      if (message?.type === type) return message as Extract<ServerMessage, { type: T }>;
      if (message) continue;
      await new Promise<void>((done, fail) => {
        this.wake = done;
        limit.onabort = () => fail(Error(`No "${type}" message arrived`));
      });
    }
  }
}

const add = (id: string, text = "Write tests"): Op => ({ type: "add", card: { id, text, column: "todo" }, before: null });

test("a change reaches everyone on the board, and nobody on another board", async (t) => {
  const app = await serve(t);
  const [board, other] = [await app.create(), await app.create()];
  const mei = await Visitor.join(app.host, board, "Mei");
  const raj = await Visitor.join(app.host, board, "Raj");
  const outsider = await Visitor.join(app.host, other, "Ali");
  assert.deepEqual(raj.welcome.people.map((p) => p.name), ["Mei", "Raj"]);
  mei.op("op-00001", add("card-aaa"));
  assert.equal((await mei.next("op")).id, "op-00001");
  const heard = await raj.next("op");
  assert.equal(heard.by.name, "Mei");
  assert.deepEqual(heard.op, add("card-aaa"));
  assert.ok(!outsider.waiting.some((m) => m.type === "op"));
});

test("the list of people updates when someone leaves", async (t) => {
  const app = await serve(t);
  const board = await app.create();
  const mei = await Visitor.join(app.host, board, "Mei");
  await mei.next("people");
  const raj = await Visitor.join(app.host, board, "Raj");
  assert.equal((await mei.next("people")).people.length, 2);
  raj.socket.close();
  assert.deepEqual((await mei.next("people")).people.map((p) => p.name), ["Mei"]);
});

test("of two edits to the same text, the second is refused", async (t) => {
  const app = await serve(t);
  const board = await app.create();
  const mei = await Visitor.join(app.host, board, "Mei");
  const raj = await Visitor.join(app.host, board, "Raj");
  mei.op("op-00001", add("card-aaa", "Old"));
  await raj.next("op");
  mei.op("op-00002", { type: "edit", id: "card-aaa", text: "From Mei", was: "Old" });
  await raj.next("op");
  raj.op("op-00003", { type: "edit", id: "card-aaa", text: "From Raj", was: "Old" });
  assert.deepEqual(await raj.next("reject"), { type: "reject", id: "op-00003", reason: "changed" });
});

test("a change sent twice is done once", async (t) => {
  const app = await serve(t);
  const board = await app.create();
  const mei = await Visitor.join(app.host, board, "Mei");
  const raj = await Visitor.join(app.host, board, "Raj");
  mei.op("op-00001", add("card-aaa"));
  mei.op("op-00002", { type: "move", id: "card-aaa", column: "doing", before: null });
  await raj.next("op");
  await raj.next("op");
  raj.op("op-00003", { type: "move", id: "card-aaa", column: "done", before: null });
  await raj.next("op");
  // Mei's browser never heard back, so it sends the old move again. Raj's newer move must stand.
  mei.op("op-00002", { type: "move", id: "card-aaa", column: "doing", before: null });
  assert.equal((await mei.next("ack")).id, "op-00002");
  const late = await Visitor.join(app.host, board, "Ali");
  assert.deepEqual(late.welcome.cards.map((c) => c.column), ["done"]);
});

test("a board survives a restart", async () => {
  const folder = mkdtempSync(join(tmpdir(), "board-"));
  try {
    const first = await start(join(folder, "test.db"));
    const board = await first.create();
    const mei = await Visitor.join(first.host, board, "Mei");
    mei.op("op-00001", add("card-aaa", "Keep me"));
    await mei.next("op");
    await first.close();
    const second = await start(join(folder, "test.db"));
    const raj = await Visitor.join(second.host, board, "Raj");
    assert.equal(raj.welcome.cards[0]!.text, "Keep me");
    await second.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

for (const gap of ["everyone has left", "a restart"]) {
  test(`a change sent again after ${gap} is still done once`, async () => {
    const folder = mkdtempSync(join(tmpdir(), "board-"));
    let app = await start(join(folder, "test.db"));
    try {
      const board = await app.create();
      const mei = await Visitor.join(app.host, board, "Mei");
      mei.op("op-00001", add("card-aaa"));
      await mei.next("op");
      const raj = await Visitor.join(app.host, board, "Raj");
      raj.op("op-00002", { type: "delete", id: "card-aaa" });
      await raj.next("op");
      if (gap === "a restart") {
        await app.close();
        app = await start(join(folder, "test.db"));
      } else {
        mei.socket.close();
        raj.socket.close();
        await Promise.all([mei.closed, raj.closed]);
        await new Promise((done) => setTimeout(done, 100)); // the server hears of it a moment later
      }
      // Mei's browser never heard back, so it sends the old card again. Raj deleted it, so it must stay away.
      const back = await Visitor.join(app.host, board, "Mei");
      back.op("op-00001", add("card-aaa"));
      assert.equal((await back.next("ack")).id, "op-00001");
      const late = await Visitor.join(app.host, board, "Ali");
      assert.deepEqual(late.welcome.cards, []);
    } finally {
      await app.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
}

test("unknown boards, other sites and bad messages are turned away", async (t) => {
  const app = await serve(t);
  const board = await app.create();
  assert.equal(await new Visitor(app.host, "not-a-real-board").closed, CLOSED.missing);
  assert.equal(await new Visitor(app.host, board, "https://evil.example").closed, 0);
  const early = new Visitor(app.host, board);
  early.socket.on("open", () => early.op("op-00001", add("card-aaa")));
  assert.equal(await early.closed, 1008);
  const odd = await Visitor.join(app.host, board, "Odd");
  odd.socket.send("hello?");
  assert.equal(await odd.closed, 1008);
  const big = await Visitor.join(app.host, board, "Big");
  big.socket.send("x".repeat(9000));
  assert.equal(await big.closed, 1009);
});

test("floods and crowds are limited", async (t) => {
  const app = await serve(t);
  const board = await app.create();
  const fast = await Visitor.join(app.host, board, "Fast");
  for (let i = 0; i < 80; i++) fast.op(`op-0000${i}`, add(`card-${i}-x`));
  assert.equal(await fast.closed, CLOSED.tooFast);
  const crowded = await app.create();
  for (let i = 0; i < MAX_PEOPLE; i++) await Visitor.join(app.host, crowded, `P${i}`);
  const extra = new Visitor(app.host, crowded);
  extra.socket.on("open", () => extra.send({ type: "hello", name: "Extra" }));
  assert.equal(await extra.closed, CLOSED.full);
});

test("only a set number of boards can be made each hour", async (t) => {
  const app = await serve(t);
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await fetch(`http://${app.host}/api/boards`, { method: "POST" })).status);
  assert.deepEqual([statuses[19], statuses[20]], [201, 429]);
});

test("paths outside the built page are not served", async (t) => {
  const app = await serve(t);
  for (const path of ["/package.json", "/..%2fpackage.json", "/api/nothing"]) {
    assert.equal((await fetch(`http://${app.host}${path}`)).status, 404, path);
  }
});
