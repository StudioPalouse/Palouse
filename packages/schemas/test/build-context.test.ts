import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BUILD_CONTEXT_MAX,
  type BuildParts,
  requiredTooLong,
  STARTER_DESIGN_SYSTEM,
  type Standard,
  standardContent,
  writeBuildContext,
} from "../src/index.ts";

const ERP = randomUUID();
const make = (title: string, more: object = {}): Standard => ({
  ...standardContent.parse({ title, guidance: `Do ${title}.\nMore about it.`, ...more }),
  ...{ id: randomUUID(), version: 2, updatedAt: "", names: {} },
});
const words = {
  tiers: [{ tier: "team" as const, blocks: ["A leaked secret"], warns: [], approval: "Nobody has to approve it." }],
  always: ["Always this."],
};
const write = (applies: Standard[], more: Partial<BuildParts> = {}) =>
  writeBuildContext({
    ...{
      riskTier: "team",
      rules: { version: 4, words },
      systems: [],
      designSystem: null,
      standards: { applies, unsure: [] },
    },
    ...more,
  });

describe("the build context", () => {
  it("has required policies whole, others as a line, and names each version", () => {
    const { text, policies } = write([make("Colors"), make("Sign-in", { required: true })]);
    expect(text).toContain("### Sign-in\n\nRequired.\n\nDo Sign-in.\nMore about it.\n\n(Version 2)");
    expect(text).toContain("- Colors (version 2): Do Colors.");
    expect(text).not.toContain("Do Colors.\nMore");
    expect(text).toContain("team risk tier (version 4)");
    expect(text).toContain("- A leaked secret");
    expect(text).toMatch(/Don't tell anyone that the app passed/);
    expect(policies.map((p) => p.title)).toEqual(["Colors", "Sign-in"]);
  });

  it("has the notes for the systems it uses, and who has to approve them", () => {
    const system = { id: ERP, name: "NetSuite", needsApproval: true, approvalNote: "Which records?" };
    const note = make("NetSuite notes", { appliesTo: { systemIds: [ERP] } });
    const { text } = write([note], { systems: [{ ...system, state: "waiting" }] });
    expect(text).toContain("More about it.");
    expect(text).toMatch(/- NetSuite: approval for this app has been asked for.*Which records\?/);
    expect(write([], { systems: [{ ...system, state: null }] }).text).toContain("needs approval for each app");
  });

  it("includes one that might apply", () => {
    const unsure = [make("Lovable", { required: true, appliesTo: { builderTools: ["lovable"] } })];
    const { text } = write([], { standards: { applies: [], unsure } });
    expect(text).toContain("Required. Only for: built with lovable.");
  });

  it("says so when nothing is set up", () => {
    expect(write([]).text).toMatch(/^This organization hasn't published any policies/);
  });

  it("shortens from the bottom, says what it left out, and never cuts a required one", () => {
    const long = "x".repeat(3_900);
    const required = [0, 1, 2, 3, 4, 5].map((n) => make(`R${n}`, { required: true, guidance: `${long}${n}.` }));
    const others = Array.from({ length: 90 }, (_, n) => make(`Other ${n}`, { guidance: "y".repeat(400) }));
    const some = write([...required.slice(0, 3), ...others]);
    expect(some.text.length).toBeLessThanOrEqual(BUILD_CONTEXT_MAX);
    expect(some.leftOut.length).toBeGreaterThan(0);
    expect(some.leftOut.every((l) => l.title.startsWith("Other"))).toBe(true);
    expect(some.text).toContain(`${some.leftOut.length} policies didn't fit here`);
    const all = write([...required, ...others]);
    for (const n of [0, 1, 2, 3, 4, 5]) expect(all.text).toContain(`${long}${n}.`);
    expect(all.leftOut).toHaveLength(90);
    expect(requiredTooLong(required.slice(0, 3))).toBeNull();
    expect(requiredTooLong(required)).toMatch(/personal and team and business-critical/);
    const critical = required.map((s) => ({ ...s, appliesTo: { ...s.appliesTo, riskTiers: ["team" as const] } }));
    expect(requiredTooLong(critical)).toMatch(/for team apps/);
  });
});

describe("the design system in it", () => {
  const designSystem = { id: ERP, name: "Ridgeline", version: 2, newest: 2, content: STARTER_DESIGN_SYSTEM };
  it("comes after the policies for its systems, and before the others", () => {
    const note = make("NetSuite notes", { appliesTo: { systemIds: [ERP] } });
    const system = { id: ERP, name: "NetSuite", needsApproval: false, approvalNote: "", state: null };
    const { text } = write([make("Colors"), note], { designSystem, systems: [system] });
    const at = ["### NetSuite notes", "## Design system: Ridgeline (version 2)", "## Other policies"].map((t) =>
      text.indexOf(t),
    );
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
  it("never pushes out a required policy, and says when it's left out itself", () => {
    const long = make("Long", { required: true, guidance: "Do this. ".repeat(430) });
    const many = Array.from({ length: 7 }, (_, i) => ({ ...long, id: randomUUID(), title: `Long ${i}` }));
    const { text } = write(many, { designSystem });
    for (const s of many) expect(text).toContain(`### ${s.title}`);
    expect(text).toContain("The design system, Ridgeline, didn't fit here.");
  });
});
