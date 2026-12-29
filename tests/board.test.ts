import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, COLUMNS, MAX_CARDS, readMessage, type Card, type Op, type ServerMessage } from "../shared/board.ts";
import { receive, view, type Sync } from "../shared/sync.ts";

const card = (id: string, column: Card["column"] = "todo", text = id): Card => ({ id, text, column });
const three = [card("card-aaa"), card("card-bbb"), card("card-ccc")];
const order = (cards: Card[] | string) => (cards as Card[]).map((c) => c.id.slice(-1)).join("");

test("cards can be moved within and between columns", () => {
  assert.equal(order(apply(three, { type: "move", id: "card-ccc", column: "todo", before: "card-aaa" })), "cab");
  assert.equal(order(apply(three, { type: "move", id: "card-aaa", column: "todo", before: null })), "bca");
  const moved = apply(three, { type: "move", id: "card-aaa", column: "done", before: null }) as Card[];
  assert.equal(moved.find((c) => c.id === "card-aaa")!.column, "done");
});

test("a target that has gone, or left the column, means the end", () => {
  assert.equal(order(apply(three, { type: "move", id: "card-aaa", column: "todo", before: "card-zzz" })), "bca");
  assert.equal(order(apply(three, { type: "move", id: "card-aaa", column: "done", before: "card-bbb" })), "bca");
});

test("an edit based on old text is refused", () => {
  assert.equal(apply(three, { type: "edit", id: "card-aaa", text: "new", was: "old" }), "changed");
  assert.equal((apply(three, { type: "edit", id: "card-aaa", text: "new", was: "card-aaa" }) as Card[])[0]!.text, "new");
});

test("repeating an operation is harmless", () => {
  const ops: Op[] = [
    { type: "add", card: card("card-ddd"), before: null },
    { type: "edit", id: "card-aaa", text: "new", was: "card-aaa" },
    { type: "move", id: "card-bbb", column: "done", before: null },
    { type: "delete", id: "card-ccc" },
  ];
  for (const op of ops) {
    const once = apply(three, op) as Card[];
    assert.deepEqual(apply(once, op), once, op.type);
  }
});

test("missing cards and full boards are reported", () => {
  assert.equal(apply([], { type: "move", id: "card-aaa", column: "done", before: null }), "missing");
  const full = Array.from({ length: MAX_CARDS }, (_, i) => card(`card-${i}-full`));
  assert.equal(apply(full, { type: "add", card: card("one-more-card"), before: null }), "full");
});

test("messages are rebuilt from known fields, and bad ones refused", () => {
  const good = { type: "op", id: "op-12345", op: { type: "add", card: { ...card("card-aaa"), extra: 1 }, before: null, x: 1 } };
  assert.deepEqual(readMessage(JSON.stringify(good)), {
    type: "op", id: "op-12345", op: { type: "add", card: card("card-aaa"), before: null },
  });
  assert.deepEqual(readMessage('{"type":"hello","name":"  Mei   Ling "}'), { type: "hello", name: "Mei Ling" });
  const op = (value: unknown) => JSON.stringify({ type: "op", id: "op-12345", op: value });
  for (const bad of [
    "", "null", "[]", "{}", '{"type":"hello","name":" "}', op(null), op({ type: "drop" }),
    op({ type: "delete", id: "../x" }),
    op({ type: "add", card: card("card-aaa", "todo", " "), before: null }),
    op({ type: "add", card: card("card-aaa", "todo", "x".repeat(501)), before: null }),
    op({ type: "add", card: { ...card("card-aaa"), column: "later" }, before: null }),
    op({ type: "move", id: "card-aaa", column: "done" }),
  ]) assert.equal(readMessage(bad), null, bad);
});

test("every screen ends up the same, whatever the timing", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 200; round++) {
    let server = three;
    let n = 0;
    const by = { id: "p", name: "p" };
    const clients = [0, 1, 2].map(() => ({
      sync: { confirmed: three, pending: [] } as Sync,
      up: [] as { id: string; op: Op }[],
      down: [] as ServerMessage[],
    }));
    const act = (c: (typeof clients)[number]) => {
      const cards = view(c.sync);
      const target = cards[random(cards.length || 1)];
      const column = COLUMNS[random(3)]!;
      const before = cards[random(cards.length || 1)]?.id ?? null;
      const kind = target ? random(4) : 0;
      const op: Op =
        kind === 0 ? { type: "add", card: card(`card-new-${n}`, column), before }
        : kind === 1 ? { type: "edit", id: target!.id, text: `text ${n}`, was: target!.text }
        : kind === 2 ? { type: "move", id: target!.id, column, before }
        : { type: "delete", id: target!.id };
      const sent = { id: `op-${n++}`, op };
      c.sync = { ...c.sync, pending: [...c.sync.pending, sent] };
      c.up.push(sent);
    };
    const serve = (c: (typeof clients)[number]) => {
      const sent = c.up.shift();
      if (!sent) return;
      const next = apply(server, sent.op);
      if (typeof next === "string") return void c.down.push({ type: "reject", id: sent.id, reason: next });
      server = next;
      for (const each of clients) each.down.push({ type: "op", ...sent, by });
    };
    const hear = (c: (typeof clients)[number]) => {
      const message = c.down.shift();
      if (message) c.sync = receive(c.sync, message);
    };
    for (let step = 0; step < 60; step++) [act, serve, hear][random(3)]!(clients[random(3)]!);
    for (const c of clients) while (c.up.length) serve(c);
    for (const c of clients) while (c.down.length) hear(c);
    for (const c of clients) {
      assert.deepEqual(view(c.sync), server);
      assert.equal(c.sync.pending.length, 0);
    }
  }
});
