import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";

/**
 * Accessible, nothing off the side of the screen, and nothing blocked by the security policy. On a phone, also no
 * field that makes an iPhone zoom in and no control too short to tap.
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
    // Links in a line of text can be shorter. Whatever stands on its own can't.
    const controls = [
      ...document.querySelectorAll(
        "button, .btn, summary, select, textarea, [role=option], nav a, .finding-row, input:not([type=checkbox], [type=radio], [type=hidden], [type=file]), label:has(input[type=checkbox], input[type=radio])",
      ),
    ];
    const height = (control: Element) => control.getBoundingClientRect().height;
    return [
      ...fields.filter((field) => Number.parseFloat(getComputedStyle(field).fontSize) < 16),
      // Half a pixel is lost to rounding.
      ...controls.filter((control) => height(control) > 1 && height(control) < 43.5),
    ].map((element) => element.outerHTML);
  });
  expect(small).toEqual([]);
}

/** Safari always lets a page copy after a tap, never lets a test read it back, and has no permission to ask for. */
export async function allowCopying(context: BrowserContext): Promise<boolean> {
  if (context.browser()?.browserType().name() === "webkit") return false;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  return true;
}

const REFUSED = "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear";
/**
 * Adds what the browser complains about to a list. To take a picture, Playwright adds a stylesheet of its own. In
 * Safari our security policy refuses it, once for each picture, and that many are left out.
 */
export function watch(page: Page, list: string[]) {
  let pictures = 0;
  if (page.context().browser()?.browserType().name() === "webkit") {
    const take = page.screenshot.bind(page);
    page.screenshot = (options) => {
      pictures++;
      return take(options);
    };
  }
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (m.text().startsWith(REFUSED) && pictures > 0) pictures--;
    else list.push(m.text());
  });
  page.on("pageerror", (e) => list.push(e.message));
}

export const problems: string[] = [];
/**
 * Every test fails if the browser complains about its page. This is a fixture because Playwright loads this file once
 * for each worker, so a hook here would only cover the first test file that a worker runs.
 */
export const test = base.extend<{ noProblems: undefined }>({
  noProblems: [
    async ({ page }, use) => {
      problems.length = 0;
      watch(page, problems);
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** The browser logs a refusal itself, so a test that causes one on purpose takes it off the list. */
export function forgive(status: string) {
  problems.splice(0, Infinity, ...problems.filter((p) => !p.includes(status)));
}
export { expect };
