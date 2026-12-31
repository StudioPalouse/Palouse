import { createHash } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { totp } from "../../server/test/totp.ts";
import { check, expect, watch } from "./check.ts";
import { emailedLink } from "./mail.ts";

/** Signed out, and at an address of their own. Otherwise the tests together use up one address's sign-ins. */
function someoneNew(browser: Browser, email: string) {
  const [a, b, c] = createHash("sha256").update(email).digest();
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { "x-test-address": `10.${a}.${b}.${c}` },
  });
}

/** Signs up for an organization of its own, because modules change the menu for everyone in it. */
export async function newcomer(
  browser: Browser,
  size: string,
  slug: string,
  modules: RegExp[],
  /** Setup goes on to adding systems and inviting people. Most tests skip that. */
  then: "skip" | "stay" = "skip",
) {
  const phone = size === "phone";
  const email = `cleo@${size}-${slug}.example`;
  const context = await someoneNew(browser, email);
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, errors);
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/${size}-${name}.png`, fullPage: true });
  const menu = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  /** On a phone, whatever isn't in the bar is on the More page. */
  const open = async (name: string) => {
    if (phone) {
      await menu.getByRole("link", { name: "More" }).click();
      await page.getByRole("main").getByRole("link", { name, exact: true }).click();
    } else {
      await menu.getByRole("link", { name, exact: true }).click();
    }
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  };

  await page.goto("/sign-up");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(emailedLink(email));
  await page.getByLabel("Your name").fill("Cleo Marsh");
  await page.getByLabel("Password", { exact: true }).fill("a long test password");
  await page.getByLabel("Confirm password").fill("a long test password");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const uri = (await page.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await page.getByLabel("6-digit code").fill(totp(uri));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("button", { name: "I saved them" }).click();
  for (const module of modules) await page.getByLabel(module).check();
  await check(page);
  await shot(`${slug}-welcome`);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Add your systems" })).toBeVisible();
  if (then === "skip") {
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("button", { name: "Skip and finish" }).click();
  }
  /** For signing in again. The one from setup works only once, so this is the next. */
  const code = () => totp(uri, 1);
  return { page, context, code, errors, shot, menu, open, phone };
}

/** Joins the organization of the admin on `page` as a member, from an invitation. */
export async function colleague(browser: Browser, page: Page, name: string, email: string, errors: string[]) {
  await page.goto("/members");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = await page.getByLabel("Invitation link").inputValue();
  const context = await someoneNew(browser, email);
  const theirs = await context.newPage();
  watch(theirs, errors);
  await theirs.goto(link);
  await theirs.getByLabel("Your name").fill(name);
  await theirs.getByLabel("Password", { exact: true }).fill("a long test password");
  await theirs.getByLabel("Confirm password").fill("a long test password");
  await theirs.getByRole("button", { name: "Create account" }).click();
  await theirs.getByRole("button", { name: "Skip for 7 days" }).click();
  await expect(theirs.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  return theirs;
}
