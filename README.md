# Live team board

A task board a team shares by link. Everyone sees each change as it happens.

![A board with three columns of cards and three people online](screenshot.png)

- **Live.** Adding, editing, dragging and deleting cards shows on every screen, with who is here and who did what.
- **Works through dropped connections.** Keep working offline with the page open. Changes are sent in order when the connection returns.
- **No silent overwrites.** If two people edit the same card, the second is told and shown their unsaved text.
- **Usable without a mouse.** Every move can also be made with the card's buttons.

Built with TypeScript, React and Node.js. The server's only package is `ws`. Storage is the SQLite built into Node.

## How it works

1. The browser shows a change at once and sends it to the server over a WebSocket.
2. The server handles one change at a time, saves it, then sends it to everyone. That gives each board a single order of events.
3. Each browser keeps the server's confirmed cards apart from its own unanswered changes, and shows one replayed on top of the other. When the server answers, the change moves from one to the other.

`shared/board.ts` holds the rules for changing a board, and both sides run it. `shared/sync.ts` holds step 3. A test runs three simulated people making random changes with random delays, and checks that all of them end up with the same board.

After a reconnect the browser sends its unanswered changes again. The server saves the last 1,000 change numbers of each board, so a repeated move can't undo a newer one.

## Run it

You need Node.js 24 or newer.

```
npm install
npm run build
npm start
```

Open http://127.0.0.1:8100, create a board, and open its link in a second window.

To work on the page, run `npm run dev` and `npm run dev:web` in two terminals and open http://127.0.0.1:5173.

## Test it

```
npm test
```

## Limits

| | |
|---|---|
| Cards | 200 per board, 500 characters each |
| People | 30 at once per board |
| New boards | 20 per hour per IP address |

## Settings

| Variable | Default | |
|---|---|---|
| `PORT` | 8100 | |
| `HOST` | 127.0.0.1 | Use 0.0.0.0 to let other devices connect |
| `DATA_DIR` | `data` | Folder for the database |
| `BOARDS_PER_HOUR` | 20 | New boards allowed per IP address |

## Before putting it online

- There are no accounts. Anyone with a board's link can read and change it. The links are random and too long to guess.
- Serve it over HTTPS. A proxy must pass WebSocket connections and the original `Host` header.
- Behind a proxy all visitors share one address, so raise `BOARDS_PER_HOUR`, or set the limit at the proxy instead.
- Run one server process, because live connections are held in its memory.
- Boards are kept until you delete them from the database. Back up `DATA_DIR`.

## How it was made

I built this with the help of AI coding assistants.
