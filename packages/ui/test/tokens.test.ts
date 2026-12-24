import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildCss, outputPath } from "../src/build-tokens.ts";

it("tokens.css matches design/tokens.json. If not, run `pnpm tokens`", () => {
  expect(readFileSync(outputPath, "utf8")).toBe(buildCss());
});

it("no color is written outside the design tokens", () => {
  const cwd = fileURLToPath(new URL("../../..", import.meta.url));
  const files = globSync(["apps/web/src/**/*.{ts,tsx,css}", "packages/ui/src/**/*.{tsx,css}"], { cwd }).filter(
    (f) => !f.endsWith("tokens.css"),
  );
  expect(files.length).toBeGreaterThan(5);
  const found = files.filter((f) =>
    /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch)\(/i.test(readFileSync(`${cwd}/${f}`, "utf8")),
  );
  expect(found).toEqual([]);
});
