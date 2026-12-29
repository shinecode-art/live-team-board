import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { apply, CLOSED, readMessage, type Card, type Person, type ServerMessage } from "../shared/board.ts";
import type { Store } from "./store.ts";

export const MAX_PEOPLE = 30;
const REMEMBERED = 1000;
const BURST = 40;
const PER_SECOND = 20;
const MAX_WAITING_BYTES = 1_000_000;

type Room = { cards: Card[]; people: Map<WebSocket, Person>; seen: Set<string> };

/** Each open board is a room. Node runs one message at a time, so changes to a board have one clear order. */
export function createLive(store: Store) {
  const rooms = new Map<string, Room>();

  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState !== socket.OPEN) return;
    // A stalled connection would otherwise fill the server's memory. The browser reconnects by itself.
    if (socket.bufferedAmount > MAX_WAITING_BYTES) return socket.terminate();
    socket.send(JSON.stringify(message));
  };
  const broadcast = (room: Room, message: ServerMessage) => {
    for (const socket of room.people.keys()) send(socket, message);
  };
  const people = (room: Room) => [...room.people.values()];

  function connect(socket: WebSocket, boardId: string) {
    let me: Person | null = null;
    let allowance = BURST;
    let last = Date.now();

    socket.on("error", () => socket.terminate());
    if (!rooms.has(boardId) && !store.load(boardId)) return socket.close(CLOSED.missing, "No such board");

    socket.on("message", (data) => {
      const now = Date.now();
      allowance = Math.min(BURST, allowance + ((now - last) / 1000) * PER_SECOND) - 1;
      last = now;
      if (allowance < 0) return socket.close(CLOSED.tooFast, "Too many messages");

      const message = readMessage(data.toString());
      if (!message) return socket.close(1008, "Message not understood");

      if (message.type === "hello") {
        if (me) return;
        let room = rooms.get(boardId);
        if (!room) {
          room = { cards: store.load(boardId) ?? [], people: new Map(), seen: new Set() };
          rooms.set(boardId, room);
        }
        if (room.people.size >= MAX_PEOPLE) return socket.close(CLOSED.full, "Board is full");
        me = { id: randomUUID(), name: message.name };
        room.people.set(socket, me);
        send(socket, { type: "welcome", you: me.id, cards: room.cards, people: people(room) });
        broadcast(room, { type: "people", people: people(room) });
        return;
      }

      const room = rooms.get(boardId);
      if (!me || !room) return socket.close(1008, "Say hello first");
      const { id, op } = message;
      // Sent again after a lost connection. It is done already, so doing it twice could undo someone else's move.
      if (room.seen.has(id)) return send(socket, { type: "ack", id });

      const next = apply(room.cards, op);
      if (typeof next === "string") return send(socket, { type: "reject", id, reason: next });
      if (next !== room.cards) store.save(boardId, next);
      room.cards = next;
      room.seen.add(id);
      if (room.seen.size > REMEMBERED) room.seen.delete(room.seen.values().next().value!);
      broadcast(room, { type: "op", id, op, by: me });
    });

    socket.on("close", () => {
      const room = rooms.get(boardId);
      if (!room?.people.delete(socket)) return;
      if (room.people.size) broadcast(room, { type: "people", people: people(room) });
      else rooms.delete(boardId);
    });
  }

  return { connect };
}
