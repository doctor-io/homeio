import "server-only";

import { Pool } from "pg";
import { serverEnv } from "@/lib/server/env";
import { logServerAction } from "@/lib/server/logging/logger";

declare global {
  var __homeioPgPool: Pool | undefined;
  var __homeioPgPoolInitLogged: boolean | undefined;
}

export const pgPool =
  globalThis.__homeioPgPool ??
  new Pool({
    connectionString: serverEnv.DATABASE_URL,
    max: serverEnv.PG_MAX_CONNECTIONS,
    min: 1,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 2_000,
  });

if (serverEnv.NODE_ENV !== "production") {
  globalThis.__homeioPgPool = pgPool;
}

// One listener per pool: in production each copy of this module (the server and
// the Next bundles) has its own, and a pool without one stops the whole process
// when Postgres restarts.
if (pgPool.listenerCount("error") === 0) {
  // A connection in use has no listener of its own; its query already reports the failure.
  pgPool.on("connect", (client) => client.on("error", () => undefined));
  pgPool.on("error", (error) => {
    logServerAction({
      level: "error",
      layer: "db",
      action: "pg.pool.error",
      status: "error",
      error,
    });
  });
}

if (!globalThis.__homeioPgPoolInitLogged) {
  logServerAction({
    level: "info",
    layer: "db",
    action: "pg.pool.init",
    status: "success",
    meta: {
      maxConnections: serverEnv.PG_MAX_CONNECTIONS,
    },
  });
  globalThis.__homeioPgPoolInitLogged = true;
}
