import { expect, test } from "bun:test";
import { joinTarget } from "./communities";

test("invite links and codes become invite tokens; community links and names become slugs", () => {
  expect(joinTarget("https://club.example.com/invite/Ab3_xY-12345678901234567")).toEqual({ inviteToken: "Ab3_xY-12345678901234567" });
  expect(joinTarget("club.example.com/invite/abc")).toEqual({ inviteToken: "abc" });
  expect(joinTarget("terminus://invite/abc")).toEqual({ inviteToken: "abc" });
  expect(joinTarget(" Ab3_xY-12345678901234567 ")).toEqual({ inviteToken: "Ab3_xY-12345678901234567" });
  expect(joinTarget("Beta")).toEqual({ slug: "beta" });
  expect(joinTarget("book-club")).toEqual({ slug: "book-club" });
  expect(joinTarget("https://club.example.com/about?community=book-club")).toEqual({ slug: "book-club" });
  expect(joinTarget("https://club.example.com/book-club")).toEqual({ slug: "book-club" });
  expect(joinTarget("   ")).toBeNull();
});
