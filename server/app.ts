import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { createLive } from "./live.ts";
import { openStore } from "./store.ts";

// Per address. Behind a proxy all visitors share one address, so raise it there.
const BOARDS_PER_HOUR = Number(process.env.BOARDS_PER_HOUR ?? 20);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // The board's address is its key, so other sites must not be told it
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'self'",
};

/** Reads the built page once at the start, so a request can only ever reach these files. */
function readPages(folder: string) {
  const files = new Map<string, { body: Buffer; type: string }>();
  if (!existsSync(folder)) return files;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const url = "/" + relative(folder, path).split(sep).join("/");
    files.set(url, { body: readFileSync(path), type: TYPES[extname(path)] ?? "application/octet-stream" });
  }
  return files;
}

export function createApp(options: { database: string; pages: string }) {
  const store = openStore(options.database);
  const live = createLive(store);
  const pages = readPages(options.pages);
  const created = new Map<string, number[]>();

  function mayCreate(visitor: string) {
    const since = Date.now() - 3_600_000;
    for (const [key, times] of created) if (times.at(-1)! < since) created.delete(key);
    const recent = (created.get(visitor) ?? []).filter((t) => t >= since);
    if (recent.length >= BOARDS_PER_HOUR) return false;
    created.set(visitor, [...recent, Date.now()]);
    return true;
  }

  const reply = (res: ServerResponse, status: number, body: string | Buffer, type: string, cache = "no-store") =>
    res.writeHead(status, { ...HEADERS, "Content-Type": type, "Cache-Control": cache }).end(body);
  const json = (res: ServerResponse, status: number, body: unknown) =>
    reply(res, status, JSON.stringify(body), "application/json");

  function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0]!;
    if (path === "/api/boards" && req.method === "POST") {
      if (!mayCreate(req.socket.remoteAddress ?? "")) {
        return json(res, 429, { error: "You've made a lot of boards. Please try again in an hour." });
      }
      const id = randomBytes(16).toString("base64url");
      store.create(id);
      return json(res, 201, { id });
    }
    if (path.startsWith("/api/")) return json(res, 404, { error: "Not found" });
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Not allowed" });
    const isPage = path === "/" || /^\/b\/[\w-]+$/.test(path);
    const file = pages.get(isPage ? "/index.html" : path);
    if (!file) return reply(res, 404, isPage ? "Run npm run build first." : "Not found", "text/plain; charset=utf-8");
    // Built files have a hash in their name, so they can be kept
    const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    reply(res, 200, file.body, file.type, cache);
  }

  const server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (problem) {
      console.error("Request failed", problem);
      if (!res.headersSent) json(res, 500, { error: "Something went wrong" });
    }
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  const answered = new WeakSet<WebSocket>();
  server.on("upgrade", (req, socket, head) => {
    const board = /^\/api\/boards\/([\w-]{8,40})\/live$/.exec(req.url ?? "")?.[1];
    // Browsers always send Origin. Another site's page may not use a visitor's browser to join.
    const origin = req.headers.origin;
    const sameSite = !origin || (URL.canParse(origin) && new URL(origin).host === req.headers.host);
    if (!board || !sameSite) return socket.end(`HTTP/1.1 ${board ? 403 : 404} Refused\r\nConnection: close\r\n\r\n`);
    sockets.handleUpgrade(req, socket, head, (ws) => {
      answered.add(ws);
      ws.on("pong", () => answered.add(ws));
      live.connect(ws, board);
    });
  });

  // Finds connections that died without saying so, such as a laptop that went to sleep
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!answered.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, 30_000);

  return {
    server,
    async close() {
      clearInterval(heartbeat);
      for (const ws of sockets.clients) ws.terminate();
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
    },
  };
}
