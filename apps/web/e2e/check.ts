import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/**
 * Accessible, nothing off the side of the screen, no field that makes an iPhone zoom in, and nothing blocked by
 * the security policy.
 */
export async function check(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const small = await page.evaluate(() =>
    matchMedia("(pointer: coarse)").matches
      ? [...document.querySelectorAll("input:not([type=checkbox], [type=radio]), select, textarea")]
          .filter((field) => Number.parseFloat(getComputedStyle(field).fontSize) < 16)
          .map((field) => field.outerHTML)
      : [],
  );
  expect(small).toEqual([]);
}

export const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
});
test.afterEach(() => expect(problems).toEqual([]));

/** The browser logs a refusal itself, so a test that causes one on purpose takes it off the list. */
export function forgive(status: string) {
  problems.splice(0, Infinity, ...problems.filter((p) => !p.includes(status)));
}
export { expect, test };
