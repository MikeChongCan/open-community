import { runAdminCli } from "@terminus/api/server";
import { modules } from "./modules";

process.exit(await runAdminCli(modules, process.argv.slice(2)));
