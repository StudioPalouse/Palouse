import { describe, expect, it } from "vitest";
import { createSystemInput, helpDesk, helpLink, matchVendor, systemKey, vendorKey } from "../src/index.ts";
import { STARTER_CATEGORIES, STARTER_SYSTEMS, STARTER_VENDORS } from "../src/starter-catalog.ts";

const known = ["Microsoft", "Salesforce", "Google", "SAP", "Oracle", "Johnson & Johnson"].map((name) => ({ name }));
const names = (name: string) => {
  const { exact, similar } = matchVendor(name, known);
  return { exact: exact?.name, similar: similar.map((s) => s.name) };
};

describe("vendor names", () => {
  it("are one vendor however they're written", () => {
    for (const name of ["Microsoft", "microsoft, inc.", "Microsoft Corporation", " MICROSOFT  Co. Ltd "]) {
      expect(names(name)).toEqual({ exact: "Microsoft", similar: [] });
    }
    expect(names("Johnson and Johnson").exact).toBe("Johnson & Johnson");
    expect(vendorKey("Nestlé")).toBe("nestle");
    // An ending is only dropped when something is left.
    expect(vendorKey("Co")).toBe("co");
    expect(vendorKey("--")).toBe("");
  });

  it("that look like a typo suggest what was meant, and others don't", () => {
    expect(names("Microsft").similar).toEqual(["Microsoft"]);
    expect(names("Salesfroce").similar).toEqual(["Salesforce"]);
    expect(names("Gogle").similar).toEqual(["Google"]);
    expect(names("Zebra Freight")).toEqual({ exact: undefined, similar: [] });
    expect(names("")).toEqual({ exact: undefined, similar: [] });
  });
});

describe("the starter catalog", () => {
  it("has no system twice, and every entry could be saved", () => {
    const keys = STARTER_SYSTEMS.map((s) => systemKey(s.name));
    expect(keys.length).toBeGreaterThan(200);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(STARTER_VENDORS.map(vendorKey)).size).toBe(STARTER_VENDORS.length);
    for (const { vendor, ...s } of STARTER_SYSTEMS) {
      expect(STARTER_CATEGORIES).toContain(s.category);
      expect([s.name, createSystemInput.safeParse({ ...s, vendorName: vendor }).success]).toEqual([s.name, true]);
      expect(s.url).toMatch(/^https:\/\/[a-z0-9]/);
    }
  });
});

describe("getting help", () => {
  it("opens an email with the system's name, or the form", () => {
    expect(helpLink("R&D board", { kind: "email", contact: "help@ridgeline.example" })).toBe(
      "mailto:help@ridgeline.example?subject=Help%20with%20R%26D%20board",
    );
    const form = "https://ridgeline.zendesk.com/new";
    expect(helpLink("NetSuite", { kind: "form", contact: form })).toBe(form);
  });

  it("knows whose form it is from the whole host", () => {
    expect(helpDesk("https://ridgeline.zendesk.com/new")).toBe("Zendesk");
    expect(helpDesk("https://ridgeline.service-now.com/sp")).toBe("ServiceNow");
    expect(helpDesk("https://forms.office.com/r/abc")).toBe("Microsoft Forms");
    for (const url of [
      "https://zendesk.com.evil.example",
      "https://notzendesk.com",
      "https://x.example/zendesk.com",
      "x",
    ]) {
      expect([url, helpDesk(url)]).toEqual([url, null]);
    }
  });
});
