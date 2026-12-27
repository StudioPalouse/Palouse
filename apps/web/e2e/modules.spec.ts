import type { Browser } from "@playwright/test";
import { totp } from "../../server/test/totp.ts";
import { check, expect, test } from "./check.ts";
import { emailedLink } from "./mail.ts";

/** A yellow square, small enough to keep here. */
const LOGO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGN4sMEfD2IYlcaGAIptux2TO3GEAAAAAElFTkSuQmCC",
  "base64",
);

/** Signs up for an organization of its own, because modules change the menu for everyone in it. */
async function newcomer(browser: Browser, size: string, slug: string, modules: RegExp[]) {
  const phone = size === "phone";
  const email = `cleo@${size}-${slug}.example`;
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
  for (const module of modules) await page.getByLabel(module).check();
  await check(page);
  await shot(`${slug}-welcome`);
  await page.getByRole("button", { name: "Finish" }).click();
  return { page, context, errors, shot, menu, open, phone };
}

test("choose modules, look after people and teams, search, and turn modules off", async ({ browser }, info) => {
  test.setTimeout(60_000);
  const size = info.project.name;
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "modules", [/^Systems/]);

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

test("keep systems, their owners, vendors and status", async ({ browser }, info) => {
  test.setTimeout(90_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Services/, /^Vendors/];
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "catalog", modules);
  const heading = (name: string, level = 1) => page.getByRole("heading", { name, level, exact: true });
  await expect(heading("Overview")).toBeVisible();

  // Pick two from the list.
  await menu.getByRole("link", { name: "Systems" }).click();
  await expect(page.getByText("No systems yet.")).toBeVisible();
  await check(page);
  await page.getByRole("link", { name: "Pick from a list" }).click();
  await expect(heading("Pick systems")).toBeVisible();
  await page.getByLabel("Search well-known systems").fill("atlassian");
  await page.getByRole("checkbox", { name: /^Confluence/ }).check();
  await page.getByRole("checkbox", { name: /^Trello/ }).check();
  await check(page);
  await shot("systems-pick");
  await page.getByRole("button", { name: "Add them" }).click();
  await expect(heading("Systems")).toBeVisible();
  await expect(page.getByRole("link", { name: /Trello/ }).filter({ visible: true })).toBeVisible();

  // Type one, with a vendor that's nearly right.
  await page.getByRole("link", { name: "Add system" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Jira wall board");
  const vendor = page.getByRole("combobox", { name: "Vendor" });
  await vendor.fill("atl");
  await expect(page.getByRole("option", { name: /^Atlassian/ })).toBeVisible();
  await check(page);
  await shot("vendor-choices");
  await vendor.fill("Atlasian");
  await expect(page.getByText("Did you mean Atlassian?")).toBeVisible();
  await check(page);
  await shot("vendor-typo");
  await page.getByRole("button", { name: "Use Atlassian" }).click();
  await expect(vendor).toHaveValue("Atlassian");
  // And with the keys.
  await vendor.fill("atl");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(vendor).toHaveValue("Atlassian");
  await page.getByLabel("How critical").selectOption("High");
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(heading("Jira wall board")).toBeVisible();

  // Its page: an owner who isn't listed yet, where to get help, a logo and an update.
  await page.getByRole("button", { name: "Add an owner" }).click();
  await page.getByLabel("Person").selectOption("Someone who isn't listed");
  await page.getByLabel("Name", { exact: true }).fill("Tomas Reyes");
  await check(page);
  await page.getByRole("button", { name: "Add owner" }).click();
  await expect(page.getByRole("link", { name: "Tomas Reyes" })).toBeVisible();
  await page.getByRole("button", { name: "Say where to get help" }).click();
  await page.getByLabel("People ask for help by").selectOption("Filling in a form");
  await page.getByLabel("Link to the form").fill("https://ridgeline.zendesk.com/new");
  await check(page);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: "Get help" })).toHaveAttribute(
    "href",
    "https://ridgeline.zendesk.com/new",
  );
  await expect(page.getByRole("link", { name: "Zendesk request form" })).toBeVisible();
  await page.getByLabel("Upload a logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: LOGO });
  await expect(page.getByRole("button", { name: "Remove logo" })).toBeVisible();
  const logo = page.locator(".logo-tile img").first();
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(10);
  await page.getByRole("button", { name: "Post an update" }).click();
  await page.getByLabel("How it is").selectOption("Down");
  await page.getByLabel("What's happening").fill("The board is blank for everyone.");
  await check(page);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("region", { name: "Status now" })).toContainText("The board is blank");
  await check(page);
  await shot("system");

  // A service, kept apart.
  await open("Services");
  await page.getByRole("link", { name: "Add service" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Payroll run");
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(heading("Payroll run")).toBeVisible();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Description").fill("Pays everyone on the 25th.");
  await check(page);
  await shot("system-form");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(heading("Payroll run")).toBeVisible();
  await expect(page.getByText("Pays everyone on the 25th.")).toBeVisible();

  await menu.getByRole("link", { name: "Systems" }).click();
  await expect(heading("Systems")).toBeVisible();
  await expect(page.getByText("Payroll run")).toBeHidden();
  await expect(page.getByText("Down").filter({ visible: true })).toBeVisible();
  await check(page);
  await shot("system-list");

  // The vendor has a page, with all three of its systems.
  await open("Vendors");
  await check(page);
  await shot("vendors");
  await page.getByRole("link", { name: /^Atlassian/ }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Contact name").fill("Jo Vane");
  await page.getByLabel("Status page").fill("https://status.atlassian.example");
  await check(page);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Jo Vane")).toBeVisible();
  await expect(page.getByRole("list", { name: "Systems" }).getByRole("listitem")).toHaveCount(3);
  await check(page);
  await shot("vendor");
  await page.getByRole("link", { name: /^Jira wall board/ }).click();
  await expect(page.getByText("From its vendor")).toBeVisible();

  await menu.getByRole("link", { name: "Overview" }).click();
  await expect(heading("Not working as usual (1)", 2)).toBeVisible();
  await expect(heading("Systems and services with no owner (3)", 2)).toBeVisible();
  await check(page);
  await shot("overview-catalog");
  if (phone) {
    await menu.getByRole("link", { name: "More" }).click();
    await check(page);
    await shot("more-catalog");
  }

  // Trello was a mistake.
  await menu.getByRole("link", { name: "Systems" }).click();
  await page
    .getByRole("link", { name: /Trello/ })
    .filter({ visible: true })
    .click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(heading("Systems")).toBeVisible();
  await expect(page.getByText("Trello")).toHaveCount(0);
  // The browser logs the answer from before signing up.
  expect(errors.filter((e) => !/status of 401/.test(e))).toEqual([]);
  await context.close();
});
