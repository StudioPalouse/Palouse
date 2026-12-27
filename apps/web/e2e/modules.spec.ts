import { totp } from "../../server/test/totp.ts";
import { check, expect, test } from "./check.ts";
import { emailedLink } from "./mail.ts";

/** In an organization of its own, because modules change the menu for everyone in it. */
test("choose modules, look after people and teams, search, and turn modules off", async ({ browser }, info) => {
  test.setTimeout(60_000);
  const size = info.project.name;
  const phone = size === "phone";
  const email = `cleo@${size}-modules.example`;
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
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
  await page.getByLabel(/^Systems/).check();
  await check(page);
  await shot("modules-welcome");
  await page.getByRole("button", { name: "Finish" }).click();

  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await expect(page.getByText("Nothing needs attention right now.")).toBeVisible();
  await expect(menu.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await check(page);
  await shot("overview-empty");

  await open("Teams");
  await expect(page.getByText("No teams yet.")).toBeVisible();
  await page.getByRole("link", { name: "Add team" }).click();
  await page.getByLabel("Name").fill("Dispatch");
  await page.getByLabel("Description").fill("Plans loads and drivers.");
  await check(page);
  await page.getByRole("button", { name: "Add team" }).click();
  await expect(page.getByRole("heading", { name: "Dispatch", level: 1 })).toBeVisible();

  await open("People");
  await page.getByRole("link", { name: "Add person" }).click();
  await page.getByLabel("Name").fill("Tomas Reyes");
  await page.getByLabel("Email").fill(`tomas@${size}-modules.example`);
  await page.getByLabel("Job title").fill("Dispatch lead");
  await page.getByLabel("Team").selectOption("Dispatch");
  await check(page);
  await shot("person-form");
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { name: "Tomas Reyes", level: 1 })).toBeVisible();
  await expect(page.getByText("Can't sign in", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByLabel("Invitation link")).toHaveValue(/\/invite#/);
  await expect(page.getByText("Invited, and hasn't joined yet")).toBeVisible();
  await check(page);
  await shot("person");
  await open("People");
  await expect(page.getByRole("link", { name: /^Tomas Reyes/ })).toBeVisible();
  await check(page);
  await shot("people");

  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill("Load board");
  await page.getByLabel("Risk tier").selectOption("Team");
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("heading", { name: "Load board", level: 1 })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Apps", exact: true }).click();
  await expect(page).toHaveURL(/\/apps$/);
  await expect(menu.getByRole("link", { name: "Apps" })).toHaveAttribute("aria-current", "page");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Apps with no owner (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
  await check(page);
  await shot("overview");
  if (phone) {
    await menu.getByRole("link", { name: "More" }).click();
    await check(page);
    await shot("more");
  }

  await page.getByRole("link", { name: "Search", exact: true }).click();
  const box = page.getByRole("searchbox", { name: "Search everything" });
  await expect(box).toBeFocused();
  await page.keyboard.type("dispatch");
  await expect(page.getByText("2 results")).toBeVisible();
  await check(page);
  await shot("search");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("link", { name: /^Tomas Reyes/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Dispatch", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Tomas Reyes/ })).toBeVisible();
  await page.goBack();
  await expect(box).toHaveValue("dispatch");

  await page.goto("/teams");
  await page.getByRole("link", { name: /^Dispatch/ }).click();
  await check(page);
  await shot("team");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(page.getByText("No teams yet.")).toBeVisible();

  await page.goto("/organization");
  await page.getByLabel(/^Systems/).uncheck();
  await page.getByRole("button", { name: "Save modules" }).click();
  await expect(menu.getByRole("link", { name: "Overview" })).toBeHidden();
  await check(page);
  await shot("modules-off");
  await page.goto("/apps");
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${size}-modules$`));
  await expect(page.getByRole("link", { name: "Search", exact: true })).toBeHidden();
  await page.goto("/people");
  await expect(page.getByRole("heading", { name: "We can't find that" })).toBeVisible();
  await check(page);
  // The browser logs the answer from before signing up, and the page that isn't there anymore.
  const expected = /status of 401|doesn't use this part of Palouse/;
  expect(errors.filter((e) => !expected.test(e))).toEqual([]);
  await context.close();
});
