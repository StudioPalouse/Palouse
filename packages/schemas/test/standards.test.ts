import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mergeStandard, type Standard, standardApplies, standardContent, standardText } from "../src/index.ts";

const [IT, SALES, ERP] = [randomUUID(), randomUUID(), randomUUID()];
const make = (more: object = {}) => standardContent.parse({ title: "Sign-in", guidance: "Use Entra ID.", ...more });
const forWhom = (appliesTo: object) => make({ appliesTo });

describe("who a standard is for", () => {
  it("is for everything when it names nothing", () => {
    expect(standardApplies(make(), {})).toBe("yes");
  });

  it("needs every part to fit, and one thing from each", () => {
    const s = forWhom({ riskTiers: ["team", "business-critical"], teamIds: [IT] });
    expect(standardApplies(s, { riskTier: "team", teamId: IT })).toBe("yes");
    expect(standardApplies(s, { riskTier: "personal", teamId: IT })).toBe("no");
    expect(standardApplies(s, { riskTier: "team", teamId: SALES })).toBe("no");
    expect(standardApplies(s, { riskTier: "team", teamId: null })).toBe("no");
  });

  it("says when it can't tell, unless another part rules it out", () => {
    const s = forWhom({ riskTiers: ["team"], builderTools: ["lovable"] });
    expect(standardApplies(s, { riskTier: "team" })).toBe("unsure");
    expect(standardApplies(s, { riskTier: "team", builderTool: "unknown" })).toBe("unsure");
    expect(standardApplies(s, { riskTier: "personal" })).toBe("no");
  });

  it("goes by the systems an app uses, and the data in them", () => {
    const erp = forWhom({ systemIds: [ERP] });
    expect(standardApplies(erp, { systems: [{ id: ERP }] })).toBe("yes");
    expect(standardApplies(erp, { systems: [] })).toBe("no");
    expect(standardApplies(erp, {})).toBe("unsure");
    const data = forWhom({ data: ["regulated"] });
    const uses = (...kinds: ("public" | "regulated" | undefined)[]) => ({
      systems: kinds.map((classification) => ({ id: ERP, classification })),
    });
    expect(standardApplies(data, uses("public", "regulated"))).toBe("yes");
    expect(standardApplies(data, uses("public"))).toBe("no");
    expect(standardApplies(data, uses("public", undefined))).toBe("unsure");
    expect(standardApplies(data, uses())).toBe("unsure");
  });
});

describe("a suggestion written from an older version", () => {
  const base = make();
  it("keeps what others changed since", () => {
    const live = make({ required: true });
    const { merged, since, conflicts } = mergeStandard(base, live, make({ guidance: "Use Okta." }));
    expect(merged).toEqual(make({ required: true, guidance: "Use Okta." }));
    expect([since, conflicts]).toEqual([["required"], []]);
  });
  it("points out what both changed", () => {
    const { conflicts } = mergeStandard(base, make({ guidance: "Use Google." }), make({ guidance: "Use Okta." }));
    expect(conflicts).toEqual(["guidance"]);
  });
  it("sees no conflict when both made the same change", () => {
    const same = make({ guidance: "Use Okta." });
    expect(mergeStandard(base, same, same).conflicts).toEqual([]);
  });
});

it("writes a standard for a coding agent", () => {
  const s: Standard = {
    ...make({
      required: true,
      use: [{ name: "Microsoft Entra ID", package: "@azure/msal-react" }],
      avoid: [{ name: "Homemade password login", note: "Nobody maintains it" }],
      appliesTo: { riskTiers: ["team"], systemIds: [ERP, SALES] },
    }),
    ...{ id: IT, version: 3, updatedAt: "", names: { [ERP]: "NetSuite" } },
  };
  expect(standardText(s)).toBe(
    [
      "## Sign-in",
      "",
      "Required. Only for: risk tier team, connects to NetSuite or a system that was deleted.",
      "",
      "Use Entra ID.",
      "",
      "Use:",
      "- Microsoft Entra ID (`@azure/msal-react`)",
      "",
      "Avoid:",
      "- Homemade password login: Nobody maintains it",
    ].join("\n"),
  );
});
