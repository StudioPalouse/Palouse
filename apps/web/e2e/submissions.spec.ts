import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

test("send in an artifact, decline it, send it again, and record an incident", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Vendors/, /^Use cases/, /^Artifacts/, /^Security incidents/];
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "reviews", modules);
  const heading = (name: string, level = 1) => page.getByRole("heading", { name, level, exact: true });
  await expect(heading("Overview")).toBeVisible();

  await page.goto("/systems/new");
  await page.getByLabel("Name", { exact: true }).fill("Power Platform");
  await page.getByRole("combobox", { name: "Vendor" }).fill("Microsoft");
  await page.getByLabel("People build apps or automations on it").check();
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(heading("Power Platform")).toBeVisible();

  // Someone who isn't an admin joins.
  await page.goto("/members");
  await page.getByLabel("Email").fill(`mia@${size}-reviews.example`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = await page.getByLabel("Invitation link").inputValue();
  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const mia = await theirs.newPage();
  const herErrors: string[] = [];
  mia.on("console", (m) => m.type() === "error" && herErrors.push(m.text()));
  mia.on("pageerror", (e) => herErrors.push(e.message));
  const miasShot = (name: string) => mia.screenshot({ path: `test-results/shots/${size}-${name}.png`, fullPage: true });
  await mia.goto(link);
  await mia.getByLabel("Your name").fill("Mia Tran");
  await mia.getByLabel("Password", { exact: true }).fill("a long test password");
  await mia.getByLabel("Confirm password").fill("a long test password");
  await mia.getByRole("button", { name: "Create account" }).click();
  await mia.getByRole("button", { name: "Skip for 7 days" }).click();
  await expect(mia.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

  await mia.goto("/artifacts");
  await expect(mia.getByText("No artifacts yet.")).toBeVisible();
  await check(mia);
  await mia.getByRole("link", { name: "Add artifact" }).click();
  await mia.getByLabel("Name", { exact: true }).fill("Load approvals");
  await mia.getByLabel("System it's built on").selectOption("Power Platform");
  await mia.getByLabel("What it does").fill("Sends big loads to a manager.");
  await expect(mia.getByText("An owner of the system approves this")).toBeVisible();
  await check(mia);
  await miasShot("artifact-form");
  await mia.getByRole("button", { name: "Add artifact" }).click();
  await expect(mia.getByRole("heading", { name: "Waiting for review" })).toBeVisible();
  await check(mia);
  await miasShot("artifact-waiting");

  // The admin declines it, and can't see it anymore.
  await page.goto("/");
  await expect(heading("Waiting for you (1)", 2)).toBeVisible();
  await check(page);
  await shot("overview-reviews");
  await page.getByRole("link", { name: /^Load approvals/ }).click();
  await expect(heading("Waiting for your review", 2)).toBeVisible();
  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await page.getByLabel("Why not?").fill("Say which loads count as big.");
  await check(page);
  await shot("artifact-decline");
  await page.getByRole("button", { name: "Decline artifact" }).click();
  await expect(heading("Artifacts")).toBeVisible();
  await expect(page.getByText("No artifacts yet.")).toBeVisible();

  // Its author reads why, changes it and sends it again.
  await mia.reload();
  await expect(mia.getByText("Say which loads count as big.")).toBeVisible();
  await check(mia);
  await miasShot("artifact-declined");
  await mia.getByRole("link", { name: "Edit" }).click();
  await mia.getByLabel("What it does").fill("Sends loads over $50,000 to a manager.");
  await mia.getByRole("button", { name: "Send again" }).click();
  await expect(mia.getByRole("heading", { name: "Waiting for review" })).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByText("Load approvals is waiting for your review").first()).toBeVisible();
  await check(page);
  await page
    .getByRole("link", { name: /^Load approvals is waiting/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(heading("Waiting for your review", 2)).toBeHidden();
  await expect(page.getByRole("link", { name: "Register as an app" })).toBeVisible();
  await check(page);
  await shot("artifact");
  await mia.reload();
  await expect(mia.getByRole("heading", { name: "Load approvals", level: 1 })).toBeVisible();
  await expect(mia.getByRole("link", { name: "Edit" })).toBeHidden();

  // It turns out to be an app.
  await page.getByRole("link", { name: "Register as an app" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Load approvals");
  await expect(page.getByLabel("System 1")).toHaveValue("Power Platform");
  await page.getByLabel("How sensitive is the data in Power Platform").selectOption("Internal");
  await page.getByLabel("Risk tier").selectOption("Team");
  await check(page);
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(heading("Load approvals")).toBeVisible();
  await page.goto("/artifacts");
  await check(page);
  await shot("artifacts");
  await page.getByRole("link", { name: /^Load approvals/ }).click();
  await expect(heading("Registered as an app", 2)).toBeVisible();

  // A use case, on the list at once because an admin adds it.
  await open("Use cases");
  await check(page);
  await page.getByRole("link", { name: "Add use case" }).click();
  await page.getByLabel("Title").fill("Freight approvals");
  await page.getByLabel("Why it matters").fill("Stops loads that lose money.");
  await page.getByLabel("Systems it uses").selectOption("Power Platform");
  await page.getByLabel("Artifacts").selectOption("Load approvals");
  await expect(page.getByRole("button", { name: "Remove Power Platform" })).toBeVisible();
  await check(page);
  await shot("use-case-form");
  await page.getByRole("button", { name: "Add use case" }).click();
  await expect(heading("Freight approvals")).toBeVisible();
  await expect(page.getByRole("list", { name: "Artifacts" }).getByRole("listitem")).toHaveCount(1);
  await check(page);
  await shot("use-case");
  await open("Use cases");
  await check(page);
  await shot("use-cases");

  // An incident at the vendor starts with its systems.
  await open("Incidents");
  await check(page);
  await page.getByRole("link", { name: "Add incident" }).click();
  await page.getByLabel("Title").fill("Sign-in keys stolen");
  await page.getByLabel("Vendor").selectOption("Microsoft");
  await page.getByLabel("Severity").selectOption("High");
  await page.getByLabel("Date").fill("2026-12-01");
  await page.getByLabel("References").fill("CVE-2026-12345");
  await check(page);
  await shot("incident-form");
  await page.getByRole("button", { name: "Add incident" }).click();
  await expect(page.getByText("1 system still to check.")).toBeVisible();
  await page.getByRole("button", { name: "Record the impact on Power Platform" }).click();
  await page.getByLabel("Impact").selectOption("Affected");
  await page.getByLabel("What you did").fill("Signed everyone out.");
  await check(page);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("1 system affected.")).toBeVisible();
  await check(page);
  await shot("incident");
  await open("Incidents");
  await check(page);
  await shot("incidents");

  // All of it shows on the system's page.
  await page.goto("/");
  await expect(heading("Open security incidents (1)", 2)).toBeVisible();
  await menu.getByRole("link", { name: "Systems" }).click();
  await page
    .getByRole("link", { name: /Power Platform/ })
    .filter({ visible: true })
    .click();
  for (const name of ["Use cases", "Artifacts", "Security incidents"]) {
    await expect(page.getByRole("list", { name, exact: true }).getByRole("listitem")).toHaveCount(1);
  }
  await check(page);
  await shot("system-everything");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(page.getByRole("alert")).toContainText("Load approvals");
  if (phone) {
    await menu.getByRole("link", { name: "More" }).click();
    await check(page);
    await shot("more-everything");
  } else {
    await open("Activity");
    await check(page);
    await shot("activity-reviews");
  }

  // Off again: gone from the menu, and back with everything when it's turned on.
  // Leaving the page before the answer arrives could stop the save.
  const saveModules = async () => {
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().endsWith("/v1/organization"),
      { timeout: 10_000 },
    );
    await page.getByRole("button", { name: "Save modules" }).click();
    expect((await saved).ok()).toBe(true);
  };
  await page.goto("/organization");
  await page.getByLabel(/^Artifacts/).uncheck();
  await saveModules();
  await page.goto("/artifacts");
  await expect(page.getByRole("heading", { name: "We can't find that" })).toBeVisible();
  await page.goto("/organization");
  await page.getByLabel(/^Artifacts/).check();
  await saveModules();
  await page.goto("/artifacts");
  await expect(page.getByRole("link", { name: /^Load approvals/ })).toBeVisible();

  // The browser logs the answer from before signing in, the refused delete and the page that wasn't there.
  const expected = /status of 40[149]|doesn't use this part of Palouse/;
  expect([...errors, ...herErrors].filter((e) => !expected.test(e))).toEqual([]);
  await theirs.close();
  await context.close();
});
