import { readFileSync } from "node:fs";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { drizzle, type PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

/** Reads a secret from `NAME`, or from the file named by `NAME_FILE` (Docker/Yoho secrets). */
export function readSecret(name: string): string | undefined {
  const value = process.env[name];
  if (value) return value;
  const file = process.env[`${name}_FILE`];
  return file ? readFileSync(file, "utf8").trim() : undefined;
}

/** postgres.js options; DATABASE_PASSWORD(_FILE) overrides the password in DATABASE_URL. */
export function connectionOptions() {
  const password = readSecret("DATABASE_PASSWORD");
  // Bounded so one slow path (a webhook holding a transaction while it waits on a provider) cannot starve every API
  // request of a connection; an abandoned transaction is rolled back by Postgres after idle_in_transaction_session_timeout.
  const max = Number(process.env.DB_POOL_MAX ?? 20);
  return {
    onnotice: () => {},
    max: Number.isInteger(max) && max > 0 ? max : 20,
    connection: { idle_in_transaction_session_timeout: 30_000 },
    ...(password ? { password } : {}),
  };
}

export function createDb(url = process.env.DATABASE_URL) {
  if (!url) throw new Error("DATABASE_URL is not set");
  return drizzle(postgres(url, connectionOptions()), { schema, casing: "snake_case" });
}

export type Db = ReturnType<typeof createDb>;
/** A database handle or an open transaction. */
export type Conn = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;
export { schema };
