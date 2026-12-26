/*
 * Every form control has an accessible name: a visible label, or `aria-label` where the design has no room. A
 * placeholder is not a name (it goes away as soon as the member types, and screen readers do not have to read it).
 */
import { parse } from "@babel/parser";
import { Glob } from "bun";
import { expect, test } from "bun:test";

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown };

const CONTROLS = new Set(["input", "textarea", "select"]);
/** Controls whose value or nothing at all is their name. */
const SELF_NAMED = new Set(["hidden", "submit", "button", "reset", "image"]);
/** The rich-text editor is a textbox that takes its name from `label`. */
const EDITOR = "RichTextEditor";

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";
const childNodes = (node: Node) => Object.entries(node).flatMap(([key, v]) => (key === "loc" ? [] : Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));

const tagOf = (el: Node) => {
  const name = (el.openingElement as Node).name as Node;
  return name.type === "JSXIdentifier" ? (name.name as string) : "";
};
const attrs = (el: Node) => (el.openingElement as Node).attributes as Node[];
const attr = (el: Node, name: string) => attrs(el).find((a) => a.type === "JSXAttribute" && (a.name as Node).name === name);
/** An attribute's source value: the string, or the expression's text for comparing `id` with `htmlFor`. */
const valueOf = (source: string, a: Node | undefined) => {
  const v = a?.value as (Node & { expression?: Node & { start: number; end: number } }) | undefined;
  if (!v) return undefined;
  if (v.type === "StringLiteral") return v.value as string;
  return v.expression ? source.slice(v.expression.start, v.expression.end) : undefined;
};

/** Whether something readable is in there besides form controls. */
function hasText(node: Node): boolean {
  if (node.type === "JSXText") return !!(node.value as string).trim();
  if (node.type === "JSXElement") {
    const tag = tagOf(node);
    if (tag === "Trans" || tag === "Plural") return true;
    return !CONTROLS.has(tag) && (node.children as Node[]).some(hasText);
  }
  if (node.type === "JSXFragment") return (node.children as Node[]).some(hasText);
  if (node.type !== "JSXExpressionContainer") return false;
  const scan = (e: Node): boolean => {
    if (e.type === "JSXElement" || e.type === "JSXFragment") return hasText(e);
    if (e.type === "ConditionalExpression") return scan(e.consequent as Node) || scan(e.alternate as Node);
    if (e.type === "LogicalExpression") return scan(e.right as Node);
    return !["JSXEmptyExpression", "NullLiteral", "BooleanLiteral"].includes(e.type);
  };
  return scan(node.expression as Node);
}

/** Components of this file that put `{children}` inside a `<label>` with their `label` prop: they name their control. */
function labelWrappers(program: Node) {
  const wraps = (node: Node): boolean =>
    (node.type === "JSXElement" && tagOf(node) === "label" && (node.children as Node[]).some((c) => c.type === "JSXExpressionContainer" && (c.expression as Node).name === "children")) ||
    childNodes(node).some(wraps);
  const found = new Set<string>();
  const visit = (node: Node) => {
    if (node.type === "FunctionDeclaration" && /^[A-Z]/.test((node.id as Node | null)?.name as string) && wraps(node)) found.add((node.id as Node).name as string);
    childNodes(node).forEach(visit);
  };
  visit(program);
  return found;
}

const programOf = (source: string) => parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] }).program as unknown as Node;

/** `line <tag>` for every control in the source that has no accessible name. `shared` are wrappers from other files. */
export function unnamedControls(source: string, shared: Iterable<string> = []): string[] {
  const program = programOf(source);
  const wrappers = new Set([...shared, ...labelWrappers(program)]);
  const labelTargets = new Set<string>();
  const collect = (node: Node) => {
    if (node.type === "JSXElement" && tagOf(node) === "label" && hasText(node)) {
      const target = valueOf(source, attr(node, "htmlFor"));
      if (target) labelTargets.add(target);
    }
    childNodes(node).forEach(collect);
  };
  collect(program);

  const unnamed: string[] = [];
  const visit = (node: Node, ancestors: Node[]) => {
    if (node.type === "JSXElement") {
      const tag = tagOf(node);
      if (tag === EDITOR && !attr(node, "label")) unnamed.push(`${node.loc!.start.line} <${tag}>`);
      if (CONTROLS.has(tag)) {
        const id = valueOf(source, attr(node, "id"));
        const exempt = SELF_NAMED.has(valueOf(source, attr(node, "type")) ?? "") || !!attr(node, "hidden") || [...ancestors, node].some((a) => a.type === "JSXElement" && !!attr(a, "aria-hidden"));
        const named =
          !!valueOf(source, attr(node, "aria-label")) ||
          !!valueOf(source, attr(node, "aria-labelledby")) ||
          (!!id && labelTargets.has(id)) ||
          ancestors.some((a) => a.type === "JSXElement" && ((tagOf(a) === "label" && hasText(a)) || (wrappers.has(tagOf(a)) && !!attr(a, "label"))));
        if (!exempt && !named) unnamed.push(`${node.loc!.start.line} <${tag}>`);
      }
    }
    for (const child of childNodes(node)) visit(child, [...ancestors, node]);
  };
  visit(program, []);
  return unnamed;
}

test("a placeholder, a bare label and an icon are not names", () => {
  expect(unnamedControls(`const a = <input placeholder="Name" />;`)).toEqual(["1 <input>"]);
  expect(unnamedControls(`const a = <label><input /></label>;`)).toEqual(["1 <input>"]);
  expect(unnamedControls(`const a = <label><Search /><select>{items.map((i) => <option key={i}>{i}</option>)}</select></label>;`)).toEqual(["1 <select>"]);
  expect(unnamedControls(`const a = <RichTextEditor placeholder="Write" />;`)).toEqual(["1 <RichTextEditor>"]);
});

test("a label, aria-label and a labelled wrapper are names", () => {
  expect(unnamedControls(`const a = <label><input type="checkbox" /> <Trans>Pinned</Trans></label>;`)).toEqual([]);
  expect(unnamedControls(`const a = <label><span>{t\`Name\`}</span><input /></label>;`)).toEqual([]);
  expect(unnamedControls(`const a = <><label htmlFor={id}>Name</label><textarea id={id} /></>;`)).toEqual([]);
  expect(unnamedControls(`const a = <input aria-label={t\`Search\`} />;`)).toEqual([]);
  expect(unnamedControls(`function F({ label, children }) { return <label>{label}{children}</label>; } const a = <F label="Name"><input /></F>;`)).toEqual([]);
  expect(unnamedControls(`const a = <><input type="hidden" /><input type="file" hidden /><div aria-hidden><input /></div></>;`)).toEqual([]);
});

test("every form control in the web app has an accessible name", async () => {
  const root = import.meta.dirname;
  const shared = labelWrappers(programOf(await Bun.file(`${root}/components/ui/field.tsx`).text()));
  expect([...shared]).toEqual(["Field"]);
  const found: string[] = [];
  for await (const file of new Glob("**/*.tsx").scan(root)) for (const hit of unnamedControls(await Bun.file(`${root}/${file}`).text(), shared)) found.push(`${file}:${hit}`);
  expect(found.sort()).toEqual([]);
  // It parses every component: seconds on a busy machine, past the runner's default of five.
}, 60_000);
