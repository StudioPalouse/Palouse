import { describe, expect, it } from "vitest";
import {
  contrast,
  contrastProblems,
  designChanges,
  designSystemContent,
  designSystemText,
  isUnchanged,
  STARTER_DESIGN_SYSTEM,
} from "../src/design-system.ts";

const color = (name: string, value: string, more: object = {}) => ({ name, type: "color", value, ...more });
const read = (tokens: object[], rules = "") => designSystemContent.safeParse({ tokens, rules });
const messages = (tokens: object[]) => read(tokens).error?.issues.map((i) => i.message) ?? [];

describe("a design system", () => {
  it("has a starter set that's valid and easy to read in both themes", () => {
    expect(designSystemContent.parse(STARTER_DESIGN_SYSTEM)).toEqual(STARTER_DESIGN_SYSTEM);
    expect(contrastProblems(STARTER_DESIGN_SYSTEM.tokens)).toEqual([]);
    // Every color for text says what it's put on, or the check above would prove nothing.
    const checked = STARTER_DESIGN_SYSTEM.tokens.filter((t) => t.on.length).map((t) => t.name);
    expect(checked).toEqual(
      ["text", "text-muted", "primary", "on-primary", "danger", "warning", "success"].map((n) => `color.${n}`),
    );
  });

  it("writes colors one way, and keeps the capitals of a font", () => {
    const { data } = read([color("a", "#0B6148"), { name: "b", type: "font", value: "IBM Plex Sans, sans-serif" }]);
    expect(data?.tokens.map((t) => t.value)).toEqual(["#0b6148", "IBM Plex Sans, sans-serif"]);
  });

  it.each([
    ["color", "red"],
    ["color", "#fff"],
    ["color", "url(https://example.com)"],
    ["size", "13"],
    ["size", "-4px"],
    ["size", "calc(1px + 1px)"],
    ["font", "a; } body { display: none"],
    ["weight", "0"],
    ["duration", "1s"],
    ["number", "1e9"],
  ])("refuses a %s of %s", (type, value) => {
    expect(read([{ name: "a", type, value }]).success).toBe(false);
  });

  it("refuses names that are there twice, odd, or missing", () => {
    expect(messages([color("a", "#000000"), color("a", "#ffffff")])).toEqual(["a is there twice"]);
    for (const name of ["A", "a b", "a..b", ".a", "__proto__", "a}"]) {
      expect(read([color(name, "#000000")]).success, name).toBe(false);
    }
    expect(messages([color("a", "#000000", { on: ["b"] })])).toEqual(["There's no color called b"]);
    expect(messages([color("a", "#000000"), { name: "s", type: "size", value: "1px", on: ["a"] }])).toContain(
      "Only a color can be put on another",
    );
  });
});

describe("contrast", () => {
  it("matches the known values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBe(1);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.478, 2);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.542, 2);
  });

  it("names the pair and the theme", () => {
    const { data } = read([
      color("ground", "#ffffff", { dark: "#000000" }),
      color("text", "#777777", { on: ["ground"] }),
      color("dim", "#000000", { dark: "#111111", on: ["ground"] }),
    ]);
    expect(contrastProblems(data?.tokens ?? [])).toEqual([
      { text: "text", on: "ground", theme: "light", ratio: 4.47 },
      { text: "dim", on: "ground", theme: "dark", ratio: 1.11 },
    ]);
  });
});

describe("as text for an agent", () => {
  const inUse = { id: "d", name: "Ridgeline", version: 1, newest: 1, content: STARTER_DESIGN_SYSTEM };
  it("has the rules and every token", () => {
    const text = designSystemText(inUse, 9_000) ?? "";
    expect(text).toContain("## Design system: Ridgeline (version 1)");
    expect(text).toContain("- color.text: #1a1d21, dark #eef0f2. Most text. Goes on color.background, color.surface.");
    for (const t of STARTER_DESIGN_SYSTEM.tokens) expect(text).toContain(`- ${t.name}: `);
    for (const c of STARTER_DESIGN_SYSTEM.components) expect(text).toContain(`- ${c.name}`);
    expect(text).toContain("- Button (instead of a plain button): Does something on this page.");
    expect(text).not.toContain("didn't fit");
  });
  it.each([0, 50, 200, 900, 1_500, 2_000])("stays within %i characters, and says what's missing", (room) => {
    const text = designSystemText(inUse, room);
    expect(text?.length ?? 0).toBeLessThanOrEqual(room);
    if (text) expect(text).toContain("didn't fit here");
  });
});

describe("components in words", () => {
  const one = { name: "Table", purpose: "Compares things", avoid: "", replaces: "table" };
  const content = (components: object[]) => designSystemContent.parse({ tokens: [], rules: "", components });
  it("need a purpose, and a name of their own", () => {
    expect(() => content([{ name: "Table" }])).toThrow();
    expect(() => content([one, { ...one, name: "table" }])).toThrow(/there twice/);
    expect(designSystemContent.parse({ tokens: [], rules: "" }).components).toEqual([]);
  });
  it("are part of what publishing changes", () => {
    const next = content([
      { ...one, avoid: "For two columns" },
      { ...one, name: "List" },
    ]);
    const changes = designChanges(content([one, { ...one, name: "Card" }]), next);
    expect(changes.components).toEqual({ added: ["List"], removed: ["Card"], changed: ["Table"] });
    expect(isUnchanged(changes)).toBe(false);
  });
  it("leave room for the tokens, and say how many are missing", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...one, name: `Part ${i}`, purpose: "x".repeat(400) }));
    const { tokens } = STARTER_DESIGN_SYSTEM;
    const inUse = { id: "d", name: "Ridgeline", version: 1, newest: 1, content: { ...content(many), tokens } };
    const text = designSystemText(inUse) ?? "";
    expect(text.length).toBeLessThanOrEqual(9_000);
    expect(text).toMatch(/\d+ of 100 components didn't fit here/);
    for (const t of tokens) expect(text).toContain(`- ${t.name}: `);
  });
});

describe("what publishing changes", () => {
  it("lists what's new, gone and different, and ignores the order", () => {
    const [first, second, ...rest] = STARTER_DESIGN_SYSTEM.tokens;
    if (!first || !second) throw new Error("The starter set is empty");
    const shuffled = { ...STARTER_DESIGN_SYSTEM, tokens: [...rest, second, first] };
    expect(isUnchanged(designChanges(STARTER_DESIGN_SYSTEM, shuffled))).toBe(true);
    const after = {
      images: [],
      components: [],
      rules: "",
      tokens: [{ ...first, value: "#000000" }, { ...second, name: "color.card" }, ...rest],
    };
    const changes = designChanges(STARTER_DESIGN_SYSTEM, after);
    expect(changes.added.map((t) => t.name)).toEqual(["color.card"]);
    expect(changes.removed.map((t) => t.name)).toEqual([second.name]);
    expect(changes.changed.map((c) => c.after.value)).toEqual(["#000000"]);
    expect(changes.rules).toBe(true);
    expect(designChanges(null, STARTER_DESIGN_SYSTEM).added).toHaveLength(STARTER_DESIGN_SYSTEM.tokens.length);
  });
});
