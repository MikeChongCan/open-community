import { runWorker } from "@terminus/api/server";
import { modules } from "./modules";

await runWorker(modules);
