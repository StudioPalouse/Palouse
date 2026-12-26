import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/**
 * Accessible, nothing off the side of the screen, and nothing blocked by the security policy. On a phone, also no
 * field that makes an iPhone zoom in and no button too short to tap.
 */
export async function check(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const small = await page.evaluate(() => {
    if (!matchMedia("(pointer: coarse)").matches) return [];
    const fields = [...document.querySelectorAll("input:not([type=checkbox], [type=radio]), select, textarea")];
    const buttons = [...document.querySelectorAll<HTMLElement>(".btn, .choices > button")];
    return [
      ...fields.filter((field) => Number.parseFloat(getComputedStyle(field).fontSize) < 16),
      ...buttons.filter((button) => button.offsetHeight > 0 && button.offsetHeight < 44),
    ].map((element) => element.outerHTML);
  });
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
