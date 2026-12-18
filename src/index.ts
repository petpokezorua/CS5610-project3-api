// hoangho-arcade-api: the Hono backend for Battleship.
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { openDb } from "./db.ts";
import { createApp } from "./http.ts";

const PORT = Number(process.env.PORT ?? 4000);

const db = await openDb(process.env.DATABASE_URL, process.env.PGLITE_DIR ?? join(import.meta.dirname, "..", ".data"));
const app = createApp(db);

const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`arcade-api listening on http://localhost:${info.port} (${process.env.DATABASE_URL ? "Postgres" : "PGlite"})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void db.close().finally(() => process.exit(0));
  });
}
