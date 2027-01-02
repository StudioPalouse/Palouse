import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

/** A yellow square, small enough to keep here. */
const LOGO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGN4sMEfD2IYlcaGAIptux2TO3GEAAAAAElFTkSuQmCC",
  "base64",
);

test("choose modules, look after people and teams, search, and turn modules off", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "modules", [/^Systems/]);

  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Getting started" })).toBeVisible();
  await page.getByRole("button", { name: "Hide this" }).click();
  await expect(page.getByText("Nothing needs attention right now.")).toBeVisible();
  await expect(menu.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await check(page);
  await shot("overview-empty");

  // The menu shrinks to icons, and stays that way after a reload. Phones have the bar at the bottom.
  const shrink = page.getByRole("button", { name: "Full menu" });
  if (phone) await expect(shrink).toBeHidden();
  else {
    const width = async () => (await menu.boundingBox())?.width;
    const full = await width();
    await expect(shrink).toHaveAttribute("aria-expanded", "true");
    await shrink.click();
    await expect(shrink).toHaveAttribute("aria-expanded", "false");
    expect(await width()).toBe(64);
    // In sight without scrolling, however much is in the menu.
    await expect(menu.getByRole("button", { name: "Sign out" })).toBeInViewport({ ratio: 1 });
    await check(page);
    await shot("menu-small");
    await open("Findings");
    await page.reload();
    await expect(menu.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
    expect(await width()).toBe(64);
    await shrink.press("Enter");
    await expect(shrink).toBeFocused();
    expect(await width()).toBe(full);

    // An area closes, and keeps the page you're on. The icons show everything, because they have no names to open.
    const build = menu.getByRole("button", { name: "Build", exact: true });
    const policies = menu.getByRole("link", { name: "Policies", exact: true });
    await build.click();
    await expect(build).toHaveAttribute("aria-expanded", "false");
    await expect(policies).toHaveCount(0);
    await expect(menu.getByRole("link", { name: "Findings", exact: true })).toBeVisible();
    await check(page);
    await shot("menu-closed");
    await page.reload();
    await expect(build).toHaveAttribute("aria-expanded", "false");
    await shrink.click();
    await expect(policies).toBeVisible();
    await shrink.click();
    await expect(policies).toHaveCount(0);
    await build.click();
    await expect(policies).toBeVisible();
  }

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
  await page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "Members" }).click();
  await expect(page.getByRole("list", { name: "Members" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("Tomas Reyes")).toBeHidden();
  await check(page);
  await shot("people-members");

  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill("Load board");
  await page.getByLabel("Risk tier").selectOption("Team");
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("heading", { name: "Load board", level: 1 })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Apps", exact: true }).click();
  await expect(page).toHaveURL(/\/apps$/);
  await expect(menu.getByRole("link", { name: "Apps" })).toHaveAttribute("aria-current", "page");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Apps that need an owner (1)" })).toBeVisible();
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

  // Each module stands on its own, and an area is there while something in it is on.
  const names = () => menu.getByRole("link").allInnerTexts();
  await page.goto("/organization");
  await page.locator("#modules summary").click();
  await page.getByLabel(/^Artifacts/).check();
  await page.getByLabel(/^Systems/).uncheck();
  await page.getByRole("button", { name: "Save modules" }).click();
  // Still open after saving, and says what's on once it's closed.
  await expect(page.getByLabel(/^Artifacts/)).toBeVisible();
  await expect(page.getByText("On: Artifacts", { exact: true })).toBeVisible();
  await page.locator("#modules summary").click();
  await expect(page.getByLabel(/^Artifacts/)).toBeHidden();
  await check(page);
  await shot("modules-closed");
  await expect(menu.getByRole("link", { name: "Systems", exact: true })).toBeHidden();
  await expect(menu.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  if (!phone) {
    await expect(menu.getByRole("group", { name: "Manage" }).getByRole("link")).toHaveText(["Artifacts"]);
    await check(page);
    await shot("menu-one-module");
  }
  await open("Artifacts");
  await open("Teams");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await check(page);
  await page.goto("/organization");
  await page.locator("#modules summary").click();
  await page.getByLabel(/^Artifacts/).uncheck();
  await page.getByRole("button", { name: "Save modules" }).click();
  await expect(menu.getByRole("link", { name: "Home", exact: true })).toBeHidden();
  await expect(menu.getByRole("group", { name: "Manage" })).toBeHidden();
  expect((await names()).map((n) => n.trim())).toEqual(
    phone
      ? ["Apps", "Findings", "Requests", "People", "Activity", "Account"]
      : [
          "Requests",
          "Approvals",
          "Activity",
          "Apps",
          "Findings",
          "Policies",
          "Release rules",
          "Design systems",
          "People",
          "Settings",
          "User settings",
        ],
  );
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
  test.setTimeout(150_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Services/, /^Vendors/];
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "catalog", modules);
  const heading = (name: string, level = 1) => page.getByRole("heading", { name, level, exact: true });
  await expect(heading("Home")).toBeVisible();

  // Pick two from the list.
  await menu.getByRole("link", { name: "Systems", exact: true }).click();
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

  // When it renews, which is soon, and what it costs.
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  await page.getByRole("button", { name: "Add renewal details" }).click();
  await page.getByLabel("Renewal date").fill(inDays(40));
  await page.getByLabel("Notice days").fill("30");
  await page.getByLabel("Cost", { exact: true }).fill("12,5");
  await page.getByLabel("Seats").fill("1200");
  await page.getByLabel("Link to the contract").fill("https://files.example/atlassian");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Enter the cost as an amount in USD, such as 1200")).toBeVisible();
  await page.getByLabel("Cost", { exact: true }).fill("12,500");
  await check(page);
  await shot("renewal-form");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("$12,500 a year", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "files.example/atlassian" })).toBeVisible();
  await expect(page.getByText(/^30 days, so tell the vendor by/)).toBeVisible();
  await check(page);
  await shot("system-renewal");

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
  await page.getByRole("button", { name: "Add renewal details" }).click();
  await page.getByLabel("Renewal date").fill(inDays(-3));
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/and that's overdue/)).toBeVisible();

  await menu.getByRole("link", { name: "Systems", exact: true }).click();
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
  await page.getByLabel("Contact email").fill("jo@atlassian.example");
  await page.getByLabel("Status page").fill("https://status.atlassian.example");
  await check(page);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Jo Vane")).toBeVisible();
  await expect(page.getByRole("list", { name: "Systems" }).getByRole("listitem")).toHaveCount(3);
  await check(page);
  await shot("vendor");
  await page.getByRole("link", { name: /^Jira wall board/ }).click();
  await expect(page.getByText("From its vendor")).toBeVisible();

  await menu.getByRole("link", { name: "Home", exact: true }).click();
  await expect(heading("Not working as usual (1)", 2)).toBeVisible();
  await expect(heading("Systems and services with no owner (3)", 2)).toBeVisible();
  const renewing = page
    .getByRole("list", { name: "Renewing in the next 90 days (2, 1 overdue)" })
    .getByRole("listitem");
  await expect(renewing).toHaveText([/^Payroll runOverdue since/, /^Jira wall boardRenews .*Give notice by/]);
  await expect(renewing.nth(1).getByRole("link", { name: "Email Jo Vane" })).toHaveAttribute(
    "href",
    "mailto:jo@atlassian.example",
  );
  await check(page);
  await shot("overview-catalog");
  if (phone) {
    await menu.getByRole("link", { name: "More" }).click();
    await check(page);
    await shot("more-catalog");
  }

  // Trello was a mistake.
  await menu.getByRole("link", { name: "Systems", exact: true }).click();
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
