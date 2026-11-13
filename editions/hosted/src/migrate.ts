import { runMigrations } from "@terminus/api/server";
import { modules } from "./modules";

await runMigrations(modules);
