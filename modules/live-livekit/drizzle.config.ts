import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  casing: "snake_case",
  migrations: { table: "__drizzle_migrations_live_livekit" },
  tablesFilter: ["live_livekit_*"],
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus" },
});
