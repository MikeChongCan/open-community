import { expect, test } from "bun:test";
import { MEMBER_WRITE_TOOLS, toolScope, writeProcedures } from "@terminus/api/mcp";
import module from "./index";

// Every write tool of this module is classified for OAuth tokens: members' own actions need community:write
// (listed in MEMBER_WRITE_TOOLS in apps/api/src/mcp.ts), everything else admin:write. A new write procedure fails here
// until it is added to one of the two lists below.
const MEMBER: string[] = ["newsletter.subscribe", "newsletter.unsubscribe"];
const ADMIN: string[] = [
  "newsletter.importSubscribers",
  "newsletter.addSubscriber",
  "newsletter.removeSubscriber",
  "newsletter.eraseSubscriber",
  "newsletter.updateSettings",
  "newsletter.createBroadcast",
  "newsletter.updateBroadcast",
  "newsletter.deleteBroadcast",
  "newsletter.testBroadcast",
  "newsletter.sendBroadcast",
  "newsletter.cancelBroadcast",
];

test("newsletter: every write procedure is classified and gets its OAuth scope", () => {
  const writes = writeProcedures(module.router!, [module.id]);
  expect(writes.map((w) => w.name).sort()).toEqual([...MEMBER, ...ADMIN].sort());
  for (const w of writes) expect([w.name, toolScope(w.path, w.route)]).toEqual([w.name, MEMBER.includes(w.name) ? "community:write" : "admin:write"]);
  for (const name of MEMBER) expect(MEMBER_WRITE_TOOLS.has(name)).toBe(true);
});
