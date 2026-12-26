import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  casing: "snake_case",
  migrations: { table: "__drizzle_migrations_commerce_stripe" },
  tablesFilter: ["commerce_stripe_*"],
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus" },
});
