/*
 * The app asks and tells in its own words: `confirm()`, `alert()` and `prompt()` draw the browser's dialog, with the
 * site's address on top and buttons in the browser's language. Ask with `askToConfirm` or `ConfirmDialog`, tell with a
 * toast, and where an action can be undone, do it and offer the undo.
 */
import { parse } from "@babel/parser";
import { Glob } from "bun";
import { expect, test } from "bun:test";

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown };

const DIALOGS = new Set(["alert", "confirm", "prompt"]);
const GLOBALS = new Set(["window", "globalThis", "self"]);

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";
const childNodes = (node: Node) => Object.entries(node).flatMap(([key, v]) => (key === "loc" ? [] : Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));

/** Every name a pattern binds: `a`, `{ b: a }`, `[a]`, `a = 1`, `...a`. */
function boundNames(node: Node | null | undefined): string[] {
  if (!node) return [];
  if (node.type === "Identifier") return [node.name as string];
  if (node.type === "ObjectProperty") return boundNames(node.value as Node);
  if (node.type === "AssignmentPattern") return boundNames(node.left as Node);
  if (node.type === "RestElement") return boundNames(node.argument as Node);
  return childNodes(node).flatMap(boundNames);
}

/** `line name()` for every browser dialog the source opens. A `confirm` of the file's own is not the browser's. */
export function browserDialogs(source: string): string[] {
  const program = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] }).program as unknown as Node;
  const own = new Set<string>();
  const declare = (node: Node) => {
    if (node.type === "VariableDeclarator") boundNames(node.id as Node).forEach((n) => own.add(n));
    if (node.type === "FunctionDeclaration") boundNames(node.id as Node | null).forEach((n) => own.add(n));
    if (/^Import.*Specifier$/.test(node.type)) own.add((node.local as Node).name as string);
    if (/Function|Method/.test(node.type) && Array.isArray(node.params)) (node.params as Node[]).flatMap(boundNames).forEach((n) => own.add(n));
    childNodes(node).forEach(declare);
  };
  declare(program);

  const found: string[] = [];
  const visit = (node: Node) => {
    if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      const callee = node.callee as Node;
      if (callee.type === "Identifier" && DIALOGS.has(callee.name as string) && !own.has(callee.name as string)) found.push(`${node.loc!.start.line} ${callee.name}()`);
      if (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") {
        const object = (callee.object as Node).name as string;
        const property = (callee.property as Node).name as string;
        if (GLOBALS.has(object) && DIALOGS.has(property)) found.push(`${node.loc!.start.line} ${object}.${property}()`);
      }
    }
    childNodes(node).forEach(visit);
  };
  visit(program);
  return found;
}

test("finds the browser's dialogs, bare or on the window", () => {
  expect(browserDialogs(`if (confirm("Sure?")) remove();`)).toEqual(["1 confirm()"]);
  expect(browserDialogs(`window.alert("No"); globalThis.prompt?.("Name");`)).toEqual(["1 window.alert()", "1 globalThis.prompt()"]);
});

test("a function of the file's own is not the browser's", () => {
  expect(browserDialogs(`const confirm = useMutation(); confirm(); function f({ alert }) { alert(); }`)).toEqual([]);
  expect(browserDialogs(`import { confirm } from "./x"; confirm(); form.prompt();`)).toEqual([]);
});

test("the web app opens none", async () => {
  const root = import.meta.dirname;
  const found: string[] = [];
  for await (const file of new Glob("**/*.{ts,tsx}").scan(root)) {
    if (file.endsWith(".test.ts")) continue;
    for (const hit of browserDialogs(await Bun.file(`${root}/${file}`).text())) found.push(`${file}:${hit}`);
  }
  expect(found.sort()).toEqual([]);
  // It parses every source file: seconds on a busy machine, past the runner's default of five.
}, 60_000);
