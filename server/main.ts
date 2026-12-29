import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";

const root = join(import.meta.dirname, "..");
const data = process.env.DATA_DIR ?? join(root, "data");
const port = Number(process.env.PORT ?? 8100);
const host = process.env.HOST ?? "127.0.0.1";

mkdirSync(data, { recursive: true });
const app = createApp({ database: join(data, "boards.db"), pages: join(root, "dist") });
app.server.listen(port, host, () => console.log(`Live team board: http://${host}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
