import { Spec, Validation } from "@cyclonedx/cyclonedx-library";
import type { ListedPackage } from "@palouse/schemas";
import { describe, expect, it } from "vitest";
import { cycloneDx, purlOf } from "../src/cyclonedx.ts";

const pack = (name: string, more: Partial<ListedPackage> = {}): ListedPackage => ({
  ecosystem: "npm",
  name,
  version: "1.0.0",
  path: "package-lock.json",
  direct: null,
  dev: false,
  ...more,
});
const about = { listedAt: "2026-12-30T12:00:00.000Z", isLatest: true, total: 1, dev: 0, missing: [], cut: false };
const app = { id: "0b6b3c52-4d5e-4f00-8a11-000000000001", name: "Orders é" };

describe("package URLs", () => {
  it("follow the rules of each kind of package", () => {
    const urls: [string, string, string, string][] = [
      ["npm", "@supabase/supabase-js", "2.45.0", "pkg:npm/%40supabase/supabase-js@2.45.0"],
      ["pypi", "Zope.Interface", "6.0", "pkg:pypi/zope-interface@6.0"],
      ["golang", "github.com/gin-gonic/gin", "v1.9.0", "pkg:golang/github.com/gin-gonic/gin@v1.9.0"],
      ["maven", "org.slf4j:slf4j-api", "2.0.1", "pkg:maven/org.slf4j/slf4j-api@2.0.1"],
      ["cargo", "serde", "1.0.0+a", "pkg:cargo/serde@1.0.0%2Ba"],
    ];
    for (const [ecosystem, name, version, url] of urls) expect(purlOf({ ecosystem, name, version })).toBe(url);
  });
});

describe("the CycloneDX file", () => {
  it("passes the official schema, whatever the names look like", async () => {
    const packages = [
      pack("react", { direct: true }),
      pack("react", { path: "apps/web/package-lock.json" }),
      pack("@types/node", { dev: true }),
      pack("strange name ü/<script>", { version: "git+https://example.com/x.git#1" }),
      pack("Jinja2", { ecosystem: "pypi", path: "requirements.txt" }),
    ];
    const missing = [{ path: "bun.lockb", why: "unread" as const }];
    const text = cycloneDx(app, { ...about, missing }, packages);
    expect(await new Validation.JsonStrictValidator(Spec.Version.v1dot7).validate(text)).toBeNull();
    const bom = JSON.parse(text);
    expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.7" });
    expect(bom.metadata.component.name).toBe("Orders é");
    expect(bom.metadata.properties).toEqual(
      expect.arrayContaining([
        { name: "palouse:complete", value: "false" },
        { name: "palouse:missing", value: "bun.lockb: couldn't be read" },
      ]),
    );
    // One entry for each package, with every file it's in.
    expect(bom.components).toHaveLength(4);
    const react = bom.components.find((c: { name: string }) => c.name === "react");
    expect(react.scope).toBeUndefined();
    expect(react.properties.filter((p: { name: string }) => p.name === "palouse:path")).toHaveLength(2);
    expect(bom.components.find((c: { group?: string }) => c.group === "@types")).toMatchObject({
      name: "node",
      scope: "excluded",
    });
    expect(text).not.toContain("license");
  });
  it("is valid without any packages", async () => {
    const text = cycloneDx(app, { ...about, total: 0 }, []);
    expect(await new Validation.JsonStrictValidator(Spec.Version.v1dot7).validate(text)).toBeNull();
  });
});
