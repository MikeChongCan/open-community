/**
 * Open-core boundary: nothing under apps/ or packages/ (the open-source community core) may
 * depend on or import anything under modules/ or editions/. Modules depend on the core, never the reverse.
 */
import { Glob } from "bun";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = async (p: string) => JSON.parse(await Bun.file(p).text());

const modulePackages = new Set<string>();
for await (const f of new Glob("{modules,editions}/*/package.json").scan(root)) modulePackages.add((await read(path.join(root, f))).name);

const violations: string[] = [];
for await (const f of new Glob("{apps,packages}/*/package.json").scan(root)) {
  const pkg = await read(path.join(root, f));
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const dep of Object.keys(pkg[field] ?? {})) {
      if (modulePackages.has(dep)) violations.push(`${f}: ${field} includes module ${dep}`);
    }
  }
}
const importRe = /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)["']([^"']+)["']/g;
for await (const f of new Glob("{apps,packages}/*/{src,test,app}/**/*.{ts,tsx,js,mjs}").scan(root)) {
  const text = await Bun.file(path.join(root, f)).text();
  for (const [, spec] of text.matchAll(importRe)) {
    const pkgName = spec!.startsWith("@") ? spec!.split("/").slice(0, 2).join("/") : spec!.split("/")[0]!;
    const target = spec!.startsWith(".") ? path.relative(root, path.resolve(root, path.dirname(f), spec!)) : "";
    if (modulePackages.has(pkgName) || /^(modules|editions)\//.test(target)) violations.push(`${f}: imports ${spec}`);
  }
}

/**
 * Clients show every date and time in the member's saved time zone, through `@terminus/client` (time-zone.ts,
 * calendar.ts, format.ts). These read the device's zone instead, so nothing else may call them.
 */
const deviceZoneRe = /\.(?:toLocale(?:Date|Time)?String|toDateString|getTimezoneOffset|(?:get|set)(?:FullYear|Month|Date|Day|Hours|Minutes))\s*\(/;
const zoneViolations: string[] = [];
for await (const f of new Glob("{apps/web,apps/mobile,packages/client}/src/**/*.{ts,tsx}").scan(root)) {
  if (/\.test\.tsx?$|^packages\/client\/src\/(?:format|time-zone)\.ts$/.test(f)) continue;
  const lines = (await Bun.file(path.join(root, f)).text()).split("\n");
  lines.forEach((line, i) => {
    if (deviceZoneRe.test(line)) zoneViolations.push(`${f}:${i + 1}: ${line.trim()}`);
  });
}

const failed = [
  ["Core must not depend on modules:", violations],
  ["Dates must use the viewer's time zone (@terminus/client), not the device's:", zoneViolations],
] as const;
for (const [title, found] of failed) if (found.length) console.error(`${title}\n` + found.map((v) => `  - ${v}`).join("\n"));
if (violations.length || zoneViolations.length) process.exit(1);
console.log(`ok: core does not depend on any of ${modulePackages.size} module/edition package(s); dates use the viewer's time zone`);
