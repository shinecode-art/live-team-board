import { CLOSED, COLUMN_NAMES, type Card, type Op, type Person, type ServerMessage } from "../shared/board.ts";
import { receive, view, type Sync } from "../shared/sync.ts";

export type Status = "connecting" | "live" | "offline" | "missing" | "full";
export type Snapshot = {
  status: Status;
  cards: Card[] | null;
  waiting: number;
  you: string;
  people: Person[];
  activity: string;
  problem: string;
};

export function newId(): string {
  // randomUUID only exists on https and localhost, and a team may open this over a local network
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

function describe(name: string, op: Op, cards: Card[]): string {
  const text = short(op.type === "add" ? op.card.text : (cards.find((c) => c.id === op.id)?.text ?? "a card"));
  if (op.type === "add") return `${name} added “${text}”`;
  if (op.type === "edit") return `${name} changed “${text}” to “${short(op.text)}”`;
  if (op.type === "move") return `${name} moved “${text}” in ${COLUMN_NAMES[op.column]}`;
  return `${name} deleted “${text}”`;
}

/** One board's connection. React reads it through `subscribe` and `snapshot`. */
export class LiveBoard {
  private board: string;
  private name: string;
  private socket: WebSocket | null = null;
  private sync: Sync = { confirmed: [], pending: [] };
  private sent = new Set<string>();
  private flushing: WebSocket | null = null;
  private loaded = false;
  private tries = 0;
  private timer = 0;
  private listeners = new Set<() => void>();
  private now: Snapshot = {
    status: "connecting", cards: null, waiting: 0, you: "", people: [], activity: "", problem: "",
  };

  constructor(board: string, name: string) {
    this.board = board;
    this.name = name;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  snapshot = () => this.now;

  private update(change: Partial<Snapshot>) {
    const cards = this.loaded ? view(this.sync) : null;
    this.now = { ...this.now, cards, waiting: this.sync.pending.length, ...change };
    for (const listener of this.listeners) listener();
  }

  start = () => {
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}/api/boards/${this.board}/live`);
    this.socket = socket;
    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", name: this.name }));
    socket.onmessage = (event) => this.hear(JSON.parse(event.data as string) as ServerMessage);
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (event.code === CLOSED.missing) return this.update({ status: "missing", people: [] });
      if (event.code === CLOSED.full && !this.loaded) return this.update({ status: "full", people: [] });
      this.update({ status: this.loaded ? "offline" : "connecting", people: [] });
      // Waits a little longer each time, with some chance, so everyone doesn't return at once
      const wait = Math.min(15_000, 500 * 2 ** this.tries++) * (0.5 + Math.random() / 2);
      this.timer = window.setTimeout(this.start, wait);
    };
    addEventListener("online", this.hurry);
  };

  stop = () => {
    clearTimeout(this.timer);
    removeEventListener("online", this.hurry);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  };

  private hurry = () => {
    if (this.socket) return;
    clearTimeout(this.timer);
    this.start();
  };

  private hear(message: ServerMessage) {
    const mine = "id" in message ? this.sync.pending.find((p) => p.id === message.id) : undefined;
    const before = this.sync.confirmed;
    this.sync = receive(this.sync, message);
    if (message.type === "welcome") {
      this.loaded = true;
      this.tries = 0;
      this.update({ status: "live", you: message.you, people: message.people });
      // Sends everything unanswered again. The server ignores what it already has.
      this.sent.clear();
      void this.flush();
    } else if (message.type === "people") {
      this.update({ people: message.people });
    } else if (message.type === "op") {
      this.update(mine ? {} : { activity: describe(message.by.name, message.op, before) });
    } else if (message.type === "reject") {
      const text = mine?.op.type === "edit" ? mine.op.text : "";
      this.update({
        problem: {
          changed: `Someone else changed this card first, so your text wasn’t saved: “${text}”`,
          missing: text ? `This card was deleted, so your text wasn’t saved: “${text}”` : "That card was deleted by someone else.",
          full: "This board is full. Delete a card to add another.",
        }[message.reason],
      });
    } else {
      this.update({});
    }
  }

  /** Sends what hasn't been sent, oldest first, in small groups to stay under the server's speed limit. */
  private async flush() {
    const socket = this.socket;
    if (!socket || this.now.status !== "live" || this.flushing === socket) return;
    this.flushing = socket;
    for (let count = 1; this.socket === socket && socket.readyState === WebSocket.OPEN; count++) {
      const next = this.sync.pending.find((p) => !this.sent.has(p.id));
      if (!next) break;
      this.sent.add(next.id);
      socket.send(JSON.stringify({ type: "op", ...next }));
      if (count % 15 === 0) await new Promise((done) => setTimeout(done, 1000));
    }
    if (this.flushing === socket) this.flushing = null;
  }
  /** Shows a change at once and sends it. While offline, it waits here until the connection is back. */
  act = (op: Op) => {
    const id = newId();
    this.sync = { ...this.sync, pending: [...this.sync.pending, { id, op }] };
    this.update({ problem: "" });
    void this.flush();
  };

  dismiss = () => this.update({ problem: "" });
}
