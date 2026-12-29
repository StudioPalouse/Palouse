import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, type Place, type Project, stringOf, textOf, walk } from "./code.ts";

/** Follows names to what they stand for, in JavaScript and TypeScript, including into the app's other files. */
export const isFunction = (n: SyntaxNode | null | undefined): boolean =>
  !!n && ["ArrowFunction", "FunctionExpression", "FunctionDeclaration", "MethodDeclaration"].includes(n.name);

type Declared = {
  from: number;
  to: number;
  /** What it was set to. Null for a parameter. */
  value: SyntaxNode | null;
  import: { module: string; name: string } | null;
  /** Which part of the value it is, when it was taken out of an object. */
  part: string | null;
  param: { fn: SyntaxNode; index: number; type: string } | null;
};
export type Known = Declared & { file: Code };
type Exported = { local: SyntaxNode | string } | { module: string; name: string };
type FileNames = { declared: Map<string, Declared[]>; exported: Map<string, Exported>; stars: string[] };

const SCOPES = new Set(["Block", "Script", "ForStatement", "CatchClause"]);
const after = (node: SyntaxNode, name: string) => {
  for (let c = node.nextSibling; c; c = c.nextSibling) if (c.name === name) return c;
  return null;
};
/** The value after "=" for a name in a declaration, and null when there's none. */
function valueAfter(node: SyntaxNode) {
  for (let c = node.nextSibling; c && c.name !== "," && c.name !== ";"; c = c.nextSibling)
    if (c.name === "Equals") return c.nextSibling;
  return null;
}
/** Names that a pattern such as { data: { user } } makes, each with the outermost property it came from. */
function* namesIn(file: Code, pattern: SyntaxNode, part: string | null = null): Generator<[string, string | null]> {
  if (pattern.name === "VariableDefinition") {
    yield [textOf({ file, node: pattern }), part];
    return;
  }
  for (const c of childrenOf(pattern)) {
    if (c.name === "PatternProperty") {
      const key = c.getChild("PropertyName") ?? c.getChild("VariableDefinition");
      const own = part ?? (key ? textOf({ file, node: key }) : null);
      for (const d of childrenOf(c))
        if (["VariableDefinition", "ObjectPattern", "ArrayPattern"].includes(d.name)) yield* namesIn(file, d, own);
    } else if (["VariableDefinition", "ObjectPattern", "ArrayPattern"].includes(c.name)) yield* namesIn(file, c, part);
  }
}
/** A function's parameters, each as the pattern or name it's written as, with its type. */
export function paramsOf(file: Code, fn: SyntaxNode): { node: SyntaxNode; type: string }[] {
  const list = fn.getChild("ParamList");
  if (!list) {
    const only = fn.getChild("VariableDefinition");
    return only && fn.name === "ArrowFunction" ? [{ node: only, type: "" }] : [];
  }
  const params: { node: SyntaxNode; type: string }[] = [];
  for (const c of childrenOf(list)) {
    if (["VariableDefinition", "ObjectPattern", "ArrayPattern"].includes(c.name)) params.push({ node: c, type: "" });
    const last = params.at(-1);
    if (c.name === "TypeAnnotation" && last && !last.type) last.type = textOf({ file, node: c });
  }
  return params;
}

const known = new WeakMap<Code, FileNames>();
export function namesOf(file: Code): FileNames {
  const old = known.get(file);
  if (old) return old;
  const names: FileNames = { declared: new Map(), exported: new Map(), stars: [] };
  known.set(file, names);
  const text = (node: SyntaxNode) => textOf({ file, node });
  const scopeOf = (node: SyntaxNode) => {
    for (let up = node.parent; up; up = up.parent) if (SCOPES.has(up.name)) return up;
    return file.tree.topNode;
  };
  const add = (name: string, scope: { from: number; to: number }, rest: Partial<Declared>) => {
    const list = names.declared.get(name) ?? [];
    list.push({ value: null, import: null, part: null, param: null, ...rest, from: scope.from, to: scope.to });
    names.declared.set(name, list);
  };
  walk(file.tree.topNode, (n) => {
    if (n.name === "ImportDeclaration") {
      const from = n.getChild("String");
      const module = from && stringOf({ file, node: from });
      if (!module) return false;
      const top = file.tree.topNode;
      for (const c of childrenOf(n)) {
        if (c.name === "VariableDefinition")
          add(text(c), top, {
            import: { module, name: c.prevSibling?.name === "as" ? "*" : "default" },
          });
        if (c.name !== "ImportGroup") continue;
        for (const d of c.getChildren("VariableDefinition")) {
          const original = d.prevSibling?.name === "as" ? d.prevSibling.prevSibling : null;
          add(text(d), top, { import: { module, name: original ? text(original) : text(d) } });
        }
      }
      return false;
    }
    if (n.name === "VariableDeclaration") {
      for (const c of childrenOf(n)) {
        if (!["VariableDefinition", "ObjectPattern", "ArrayPattern"].includes(c.name)) continue;
        const value = valueAfter(c);
        const required = value && /^require\(\s*["']([^"']+)["']\s*\)(?:\.(\w+))?$/.exec(text(value));
        for (const [name, part] of namesIn(file, c)) {
          add(name, scopeOf(n), {
            value,
            part,
            import: required ? { module: required[1] ?? "", name: part ?? required[2] ?? "default" } : null,
          });
        }
      }
    }
    if (n.name === "FunctionDeclaration" || n.name === "ClassDeclaration") {
      const name = n.getChild("VariableDefinition");
      if (name) add(text(name), scopeOf(n), { value: n });
    }
    if (isFunction(n) || (n.name === "Property" && n.getChild("ParamList"))) {
      for (const [index, p] of paramsOf(file, n).entries())
        for (const [name, part] of namesIn(file, p.node)) add(name, n, { part, param: { fn: n, index, type: p.type } });
    }
    if (n.name === "ExportDeclaration") {
      const from = n.getChild("String");
      const module = from && stringOf({ file, node: from });
      const group = n.getChild("ExportGroup");
      const local =
        n.getChild("VariableDeclaration") ?? n.getChild("FunctionDeclaration") ?? n.getChild("ClassDeclaration");
      if (n.getChild("default")) {
        const node = local ?? childrenOf(n).findLast((c) => ![";", "default", "export"].includes(c.name));
        if (node) names.exported.set("default", { local: node });
      } else if (group) {
        for (const item of splitBy(childrenOf(group), ",")) {
          const [first, , last] = item.filter((i) => !["{", "}", "type"].includes(i.name));
          if (!first) continue;
          const [inside, outside] = [text(first), text(last ?? first)];
          names.exported.set(outside, module ? { module, name: inside } : { local: inside });
        }
      } else if (module && n.getChild("Star")) names.stars.push(module);
      else if (local?.name === "VariableDeclaration") {
        for (const c of childrenOf(local))
          for (const [name] of namesIn(file, c)) names.exported.set(name, { local: name });
      } else {
        const name = local?.getChild("VariableDefinition");
        if (name) names.exported.set(text(name), { local: text(name) });
      }
    }
    // module.exports = router, module.exports = { a, b } and exports.a = ...
    if (n.name === "AssignmentExpression" && n.firstChild) {
      const left = text(n.firstChild);
      const value = n.lastChild;
      if (left === "module.exports" && value) {
        names.exported.set("default", { local: value });
        if (value.name === "ObjectExpression") {
          for (const p of value.getChildren("Property")) {
            const key = p.getChild("PropertyDefinition");
            const set = after(p.firstChild ?? p, ":")?.nextSibling;
            if (key) names.exported.set(text(key), { local: set ?? (p.getChild("ParamList") ? p : text(key)) });
          }
        }
      } else if (/^(module\.)?exports\.\w+$/.test(left) && value)
        names.exported.set(left.split(".").at(-1) ?? "", { local: value });
    }
    return undefined;
  });
  return names;
}
function splitBy(nodes: SyntaxNode[], name: string) {
  const groups: SyntaxNode[][] = [[]];
  for (const n of nodes) {
    if (n.name === name) groups.push([]);
    else groups.at(-1)?.push(n);
  }
  return groups.filter((g) => g.length);
}

/** What a name means at this place: the closest declaration around it. */
export function lookUp(file: Code, name: string, at: number): Known | null {
  const all = (namesOf(file).declared.get(name) ?? []).filter((d) => d.from <= at && at <= d.to);
  const closest = all.reduce<Declared | null>(
    (best, d) => (!best || d.to - d.from <= best.to - best.from ? d : best),
    null,
  );
  return closest && { ...closest, file };
}

/** Takes off what doesn't change the value: brackets, "as", "!", "satisfies" and await. */
export function bare(node: SyntaxNode): SyntaxNode {
  for (let n = node; ; ) {
    const inner =
      n.name === "ParenthesizedExpression" || n.name === "AwaitExpression"
        ? itemsOf(n).find((c) => c.name !== "await")
        : n.name === "PostfixExpression"
          ? n.firstChild
          : n.name === "BinaryExpression" && (n.getChild("as") || n.getChild("satisfies"))
            ? n.firstChild
            : null;
    if (!inner) return n;
    n = inner;
  }
}

const MAX_STEPS = 12;
export type Resolved = Place & { /** The part of it that was asked for. */ part: string | null };

export class Names {
  readonly project: Project;
  constructor(project: Project) {
    this.project = project;
  }

  exported(file: Code, name: string, steps = 0): Resolved | null {
    if (steps > MAX_STEPS) return null;
    const { exported, stars } = namesOf(file);
    const found = exported.get(name);
    if (found && "local" in found) {
      if (typeof found.local !== "string") return this.value({ file, node: found.local }, steps + 1);
      const known = lookUp(file, found.local, file.tree.topNode.from);
      return known && this.follow(known, steps + 1);
    }
    if (found) {
      const next = this.project.script(file, found.module);
      return next && this.exported(next, found.name, steps + 1);
    }
    if (name === "default") return null;
    for (const star of stars) {
      const next = this.project.script(file, star);
      const value = next && this.exported(next, name, steps + 1);
      if (value) return value;
    }
    return null;
  }

  private follow(known: Known, steps: number): Resolved | null {
    if (known.import) {
      const next = this.project.script(known.file, known.import.module);
      return next && this.exported(next, known.import.name, steps + 1);
    }
    if (!known.value) return null;
    const value = this.value({ file: known.file, node: known.value }, steps + 1);
    if (!value || !known.part) return value;
    return this.member(value, known.part, steps + 1) ?? { ...value, part: known.part };
  }

  /** Where an expression's value is written: a function, a class, an object or a call. Null when it isn't in the app. */
  value(at: Place, steps = 0): Resolved | null {
    if (steps > MAX_STEPS) return null;
    const { file } = at;
    const node = bare(at.node);
    if (node.name === "VariableName") {
      const known = lookUp(file, textOf({ file, node }), node.from);
      return known && this.follow(known, steps + 1);
    }
    if (node.name === "MemberExpression") {
      const name = node.getChild("PropertyName");
      const object = node.firstChild;
      if (!name || !object) return null;
      const wanted = textOf({ file, node: name });
      const top = bare(object);
      // import * as auth from "./auth"
      const known = top.name === "VariableName" ? lookUp(file, textOf({ file, node: top }), top.from) : null;
      if (known?.import && ["*", "default"].includes(known.import.name)) {
        const next = this.project.script(file, known.import.module);
        const direct = next && this.exported(next, wanted, steps + 1);
        if (direct) return direct;
      }
      const on = this.value({ file, node: top }, steps + 1);
      return on && this.member(on, wanted, steps + 1);
    }
    return { file, node, part: null };
  }

  private member(on: Resolved, name: string, steps: number): Resolved | null {
    if (steps > MAX_STEPS) return null;
    const { file } = on;
    const node = bare(on.node);
    if (node.name === "ObjectExpression") {
      for (const p of node.getChildren("Property")) {
        const key = p.getChild("PropertyDefinition");
        if (!key || textOf({ file, node: key }) !== name) continue;
        if (p.getChild("ParamList")) return { file, node: p, part: null };
        const set = after(key, ":")?.nextSibling;
        return this.value({ file, node: set ?? key }, steps + 1) ?? this.shorthand(file, key, steps);
      }
    }
    if (node.name === "ClassDeclaration" || node.name === "ClassExpression") {
      const body = node.getChild("ClassBody");
      for (const m of body?.getChildren("MethodDeclaration") ?? []) {
        const key = m.getChild("PropertyDefinition");
        if (key && textOf({ file, node: key }) === name) return { file, node: m, part: null };
      }
      for (const m of body?.getChildren("PropertyDeclaration") ?? []) {
        const key = m.getChild("PropertyDefinition");
        const set = key && textOf({ file, node: key }) === name ? after(key, "Equals")?.nextSibling : null;
        if (set) return this.value({ file, node: set }, steps + 1);
      }
    }
    if (node.name === "NewExpression") {
      const made = node.getChild("VariableName");
      const type = made && this.value({ file, node: made }, steps + 1);
      return type && type.node.name !== "NewExpression" ? this.member(type, name, steps + 1) : null;
    }
    return null;
  }
  private shorthand(file: Code, key: SyntaxNode, steps: number) {
    const known = lookUp(file, textOf({ file, node: key }), key.from);
    return known && this.follow(known, steps + 1);
  }

  /** Where a name comes from, when that's a package: "@clerk/nextjs/server". */
  packageOf(at: Place): string | null {
    let node = bare(at.node);
    while ((node.name === "MemberExpression" || node.name === "CallExpression") && node.firstChild)
      node = bare(node.firstChild);
    if (node.name !== "VariableName") return null;
    const known = lookUp(at.file, textOf({ file: at.file, node }), node.from);
    if (!known?.import) return null;
    return this.project.script(at.file, known.import.module) ? null : known.import.module;
  }
}
