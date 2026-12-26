import { expect, test } from "bun:test";
import { composerStatus, type StatusInput } from "./composer-status";

const calm: StatusInput = { refusedSwitch: null, failure: null, blocked: null, sent: null, when: "Publishes now.", audience: "Everyone can see it.", topics: null, saved: "Saved.", elsewhere: null };
const said = (input: Partial<StatusInput>) => composerStatus({ ...calm, ...input }).map((p) => p.text);

test("with nothing wrong it says when, who and whether it is saved", () => {
  expect(said({})).toEqual(["Publishes now.", "Everyone can see it.", "Saved."]);
});

test("a problem leaves only who can see it, while it can be sent", () => {
  expect(said({ failure: "Not sent.", saved: "Not saved." })).toEqual(["Not sent.", "Everyone can see it."]);
  expect(said({ refusedSwitch: "Not opened.", saved: "Not saved." })).toEqual(["Not opened.", "Everyone can see it."]);
  expect(said({ failure: "Not sent.", blocked: { text: "Still uploading.", wrong: false } })).toEqual(["Not sent."]);
});

test("there is one problem at most: the last act's", () => {
  expect(said({ failure: "Not sent.", refusedSwitch: "Not opened." })).toEqual(["Not opened.", "Everyone can see it."]);
  expect(said({ failure: "Not sent.", blocked: { text: "That time has passed.", wrong: true } })).toEqual(["That time has passed."]);
});

test("something still to do is not a problem: it leads the facts", () => {
  expect(composerStatus({ ...calm, blocked: { text: "Write something.", wrong: false }, when: null, audience: null })).toEqual([
    { text: "Write something.", tone: "plain" },
    { text: "Saved.", tone: "fact" },
  ]);
});
