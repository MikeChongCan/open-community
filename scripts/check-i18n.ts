/**
 * Translation catalogs are in sync and complete (CI):
 * 1. `lingui extract --clean` in every Lingui project changes no committed .po file (every message in the code is in
 *    the catalogs, and nothing stale is left);
 * 2. `lingui compile --strict` succeeds everywhere (no locale is missing a translation, every message compiles);
 *    the packages' compiled TypeScript catalogs (imported by the Bun server) match their .po files.
 * Placeholder and tag consistency per translation is checked by packages/i18n/test/catalogs.test.ts.
 */
import { $ } from "bun";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const projects = [
  { dir: "apps/web", catalogs: "apps/web/src/locales", compile: [] as string[] },
  { dir: "apps/mobile", catalogs: "apps/mobile/src/locales", compile: [] as string[] },
  { dir: "packages/i18n", catalogs: "packages/i18n/locales", compile: ["--typescript"] },
];

let failed = false;
for (const p of projects) {
  const cwd = path.join(root, p.dir);
  const extract = await $`bunx lingui extract --clean`.cwd(cwd).nothrow().quiet();
  if (extract.exitCode !== 0) {
    console.error(`✗ ${p.dir}: lingui extract failed\n${extract.stderr}`);
    failed = true;
    continue;
  }
  const compile = await $`bunx lingui compile --strict ${p.compile}`.cwd(cwd).nothrow().quiet();
  if (compile.exitCode !== 0) {
    console.error(`✗ ${p.dir}: lingui compile --strict failed (missing translations?)\n${compile.stdout}\n${compile.stderr}`);
    failed = true;
  }
  const changed = (await $`git status --porcelain -- ${p.catalogs}`.cwd(root).text()).trim();
  if (changed) {
    console.error(`✗ ${p.dir}: catalogs are out of date; run \`bun run i18n:extract\` and commit:\n${changed}`);
    failed = true;
  } else console.log(`ok: ${p.dir} catalogs are extracted, complete and compiled`);
}
process.exit(failed ? 1 : 0);
