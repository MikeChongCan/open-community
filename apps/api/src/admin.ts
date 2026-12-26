import { runAdminCli } from "./admin-cli";

process.exit(await runAdminCli([], process.argv.slice(2)));
