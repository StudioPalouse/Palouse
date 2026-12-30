import { describe, expect, it } from "vitest";
import { matchesHost, type Sign, systemsIn } from "../src/signs.ts";

const sign = (kind: Sign["kind"], name: string, called = false): Sign => ({
  kind,
  name,
  path: "a.ts",
  line: 2,
  called,
});
const names = (...signs: Sign[]) => systemsIn(signs).systems.map((s) => s.name);

describe("systemsIn", () => {
  it("knows a system by its address alone", () => {
    expect(systemsIn([sign("host", "*.suitetalk.api.netsuite.com", true)])).toEqual({
      systems: [
        {
          key: "netsuite",
          name: "NetSuite",
          evidence: ["*.suitetalk.api.netsuite.com in a.ts, line 2"],
          signs: ["host:*.suitetalk.api.netsuite.com"],
        },
      ],
      hosts: [],
    });
  });
  it("doesn't take a look-alike for the real thing", () => {
    expect(matchesHost("*.netsuite.com", "evilnetsuite.com")).toBe(false);
    expect(matchesHost("*.netsuite.com", "netsuite.com.evil.io")).toBe(false);
    expect(matchesHost("api.stripe.com", "x.api.stripe.com")).toBe(false);
  });
  it("knows packages and settings, also in Python", () => {
    expect(names(sign("package", "@slack/web-api"))).toEqual(["Slack"]);
    expect(names(sign("package", "py:slack_sdk.web"))).toEqual(["Slack"]);
    expect(names(sign("package", "py:snowflake.connector"))).toEqual(["Snowflake"]);
    expect(names(sign("setting", "VITE_NETSUITE_URL"))).toEqual(["NetSuite"]);
    expect(names(sign("package", "react"), sign("setting", "PORT"))).toEqual([]);
  });
  it("lists hosts it has no name for, when the code calls them", () => {
    const { hosts } = systemsIn([
      sign("host", "erp.corp.net", true),
      sign("host", "just.mentioned.io"),
      sign("host", "fonts.googleapis.com", true),
    ]);
    expect(hosts).toEqual([{ host: "erp.corp.net", places: ["a.ts, line 2"] }]);
  });
  it("uses the names an organization gave its hosts", () => {
    const { systems, hosts } = systemsIn(
      [sign("host", "erp.corp.net", true)],
      [{ host: "erp.corp.net", name: "Our ERP" }],
    );
    expect(systems.map((s) => s.name)).toEqual(["Our ERP"]);
    expect(hosts).toEqual([]);
  });
});
