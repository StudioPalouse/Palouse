import type { Locator, Page } from "@playwright/test";
import { check, expect, forgive, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

/** Moves on with Tab until this has the focus. Fails if the focus can't be seen anywhere on the way. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  const passed: string[] = [];
  // On a Mac, Safari's Tab key only goes to fields. With Option it goes to links and buttons too.
  const safari = page.context().browser()?.browserType().name() === "webkit";
  const key = safari && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press(key);
    const at = await page.evaluate(() => {
      const element = document.activeElement;
      // After the last one, the focus leaves the page for a moment.
      if (!element || element === document.body) return null;
      const { outlineStyle, outlineWidth } = getComputedStyle(element);
      return {
        what: element.outerHTML.slice(0, 160),
        seen: outlineStyle !== "none" && Number.parseFloat(outlineWidth) >= 2 && element.getClientRects().length > 0,
      };
    });
    if (at) expect(at.seen, `Nothing shows that the focus is on ${at.what}`).toBe(true);
    if (await target.evaluate((element) => element === document.activeElement)) return;
    passed.push(at?.what ?? "nothing");
  }
  throw new Error(`Tab never got there. It went through:\n${passed.join("\n")}`);
}

test("add an app and open a finding with only a keyboard", async ({ browser }, info) => {
  test.skip(info.project.name === "phone", "Phones have no Tab key");
  test.setTimeout(90_000);
  const { page, context, errors, menu } = await newcomer(browser, info.project.name, "keyboard", [/^Systems/]);
  const press = async (target: Locator, key = "Enter") => {
    await tabTo(page, target);
    await page.keyboard.press(key);
  };
  await press(menu.getByRole("link", { name: "Apps", exact: true }));
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await press(page.getByRole("link", { name: "Add app" }).first());
  await tabTo(page, page.getByLabel("Link to the repo"));
  await page.keyboard.type("https://github.com/acme/public-app");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Read from main at c0ffee/)).toBeVisible();

  await tabTo(page, page.getByLabel("Risk tier"));
  await page.keyboard.type("Team");
  await expect(page.getByLabel("Risk tier")).toHaveValue("team");
  for (const field of await page.getByLabel(/^How sensitive/).all()) {
    await tabTo(page, field);
    await page.keyboard.type("Internal");
    await expect(field).toHaveValue("internal");
  }
  await press(page.getByRole("button", { name: "Add app" }));
  await press(page.getByRole("button", { name: "Scan", exact: true }));
  await expect(page.getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
  await press(page.getByRole("link", { name: /src\/Notes.tsx:5/ }));
  await expect(page.getByRole("region", { name: "Code" })).toBeVisible();
  await check(page);
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
  await context.close();
});

test("a dialog takes the focus, and gives it back when it closes", async ({ page }, info) => {
  await page.goto("/members");
  const bell = page.getByRole("button", { name: /^Notifications/ });
  const news = page.getByRole("dialog", { name: "Notifications" });
  await bell.focus();
  await page.keyboard.press("Enter");
  await expect(news.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(news).toBeHidden();
  await expect(bell).toBeFocused();

  // Stands in for a session that's more than 15 minutes old.
  let refusals = 2;
  await page.route("**/api/v1/invitations", async (route) => {
    if (route.request().method() !== "POST" || !refusals) return route.fallback();
    refusals--;
    await route.fulfill({ status: 403, json: { error: "Enter a code", code: "confirm" } });
  });
  await page.route("**/two-factor/verify-totp", (route) => route.fulfill({ json: { ok: true } }));
  const send = page.getByRole("button", { name: "Send invitation" });
  const dialog = page.getByRole("dialog", { name: "Confirm it's you" });
  const code = dialog.getByLabel("6-digit code");
  await page.getByLabel("Email").fill(`focus-${info.project.name}@example.com`);
  await send.focus();
  await page.keyboard.press("Enter");
  await expect(code).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(send).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(code).toBeFocused();
  await page.keyboard.type("123456");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Invitation link")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(send).toBeFocused();
  // The browser logs the refusals itself.
  forgive("403");
});

test("nothing moves for someone who asked for less motion", async ({ page }) => {
  const moving = () =>
    page.evaluate(() => {
      const seconds = (list: string) => Math.max(...list.split(",").map(Number.parseFloat));
      return [...document.querySelectorAll("*")].filter((element) => {
        const { transitionDuration, animationName, animationDuration } = getComputedStyle(element);
        return seconds(transitionDuration) > 0 || (animationName !== "none" && seconds(animationDuration) > 0);
      }).length;
    });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  // Otherwise the test would pass on a page where nothing could move anyway.
  expect(await moving()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await moving()).toBe(0);
});
