import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/** Accessible, nothing off the side of the screen, and nothing blocked by the security policy. */
async function check(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}

let problems: string[];
test.beforeEach(({ page }) => {
  problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
});
test.afterEach(() => expect(problems).toEqual([]));

/** Both screen sizes share one Palouse, so they add different repos. */
const REPO = {
  desktop: {
    name: "Invoice matcher",
    link: "https://github.com/ridgeline/invoice-matcher",
    builder: "Lovable",
    system: "NetSuite",
  },
  phone: {
    name: "Rate lookup",
    link: "https://github.com/ridgeline/tools/tree/main/apps/rate-lookup",
    builder: "Claude Code",
    system: "Snowflake",
  },
};

test("connect GitHub and add an app from its repo", async ({ page }, info) => {
  const repo = REPO[info.project.name as keyof typeof REPO];
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${name}.png`, fullPage: true });
  await page.goto("/");
  await page.getByRole("link", { name: "Add app" }).first().click();
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(page.getByText("GitHub is connected")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add ridgeline/invoice-matcher" })).toBeVisible();
  await check(page);
  await shot("repo");

  if (info.project.name === "desktop") {
    await page.getByRole("button", { name: "Add ridgeline/invoice-matcher" }).click();
  } else {
    await page.getByLabel("Link to the repo").fill(repo.link);
    await page.getByRole("button", { name: "Read repo" }).click();
  }
  await expect(page.getByText(/Read from main at c0ffee/)).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(repo.name);
  await expect(page.getByLabel("Built with")).toHaveValue(repo.builder.toLowerCase().replace(" ", "-"));
  await check(page);
  await shot("found");
  await page.getByLabel("Owner", { exact: true }).selectOption("Add Tomas Reyes");
  await page.getByLabel("Risk tier").selectOption("Team");
  const allowed = page.getByLabel(/I'm allowed/);
  if (await allowed.isVisible()) await allowed.check();
  for (const field of await page.getByLabel(/^How sensitive/).all()) await field.selectOption("Confidential");
  await page.getByRole("button", { name: "Add app" }).click();

  await expect(page.getByRole("heading", { name: repo.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^ridgeline\// })).toBeVisible();
  await expect(page.getByText(/Found: /).first()).toBeVisible();
  await check(page);
  await shot("from-repo");

  await page.goto("/apps/new");
  await page.getByLabel("Link to the repo").fill(repo.link);
  await page.getByRole("button", { name: "Read repo" }).click();
  await expect(page.getByText("already registered as")).toBeVisible();

  await page.goto("/systems");
  const system = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: repo.system, exact: true }) });
  await expect(system.getByRole("link", { name: repo.name })).toBeVisible();
  await check(page);
  await shot("systems");
});

test("combine a system that was entered twice", async ({ page }, info) => {
  const [right, wrong] = [`Workday ${info.project.name}`, `Workday HR ${info.project.name}`];
  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill(`Leave ${info.project.name}`);
  await page.getByLabel("Risk tier").selectOption("Personal");
  for (const [i, name] of [right, wrong].entries()) {
    await page.getByRole("button", { name: "Add system" }).click();
    await page.getByLabel(`System ${i + 1}`, { exact: true }).fill(name);
    await page.getByLabel(`How sensitive is the data in ${name}`, { exact: true }).selectOption("Internal");
  }
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("link", { name: "Link its repo" })).toBeVisible();
  await page.goto("/systems");
  await page.getByRole("button", { name: `Rename ${wrong}` }).click();
  await page.getByLabel("System name").fill(right);
  problems.length = 0;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("already a system");
  await check(page);
  // The browser logs the refusal itself.
  problems = problems.filter((p) => !p.includes("409"));
  await page.getByRole("button", { name: "Combine them" }).click();
  await expect(page.getByRole("heading", { name: wrong })).toBeHidden();
  await expect(page.getByRole("heading", { name: right, exact: true })).toBeVisible();
});

test("register, change and retire an app", async ({ page }, info) => {
  const name = `Invoice Matcher ${info.project.name}`;
  await page.goto("/");
  await page.getByRole("link", { name: "Add app" }).first().click();
  await page.getByRole("link", { name: "Add it by hand" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What it does").fill("Matches carrier invoices to loads");
  await page.getByLabel("Owner", { exact: true }).selectOption("Someone new");
  await page.getByLabel("New owner's name").fill("Tomas Reyes");
  await page.getByLabel("Team", { exact: true }).selectOption("New team");
  await page.getByLabel("New team's name").fill(`Finance ${info.project.name}`);
  await page.getByLabel("Built with").selectOption("Power Apps");
  await page.getByLabel("Risk tier").selectOption("Business-critical");
  await page.getByLabel("Web address").fill("https://invoices.example.com");
  await page.getByLabel(/I'm allowed/).check();
  await page.getByRole("button", { name: "Add system" }).click();
  await page.getByLabel("System 1", { exact: true }).fill("NetSuite");
  await page.getByLabel("How sensitive is the data in NetSuite").selectOption("Confidential");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-form.png`, fullPage: true });
  await page.getByRole("button", { name: "Add app" }).click();

  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Not scanned")).toBeVisible();
  await expect(page.locator("nav a[aria-current=page]").filter({ visible: true })).toHaveText("Apps");
  await expect(page.getByText("invoices.example.com")).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-detail.png`, fullPage: true });

  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Risk tier").selectOption("Team");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("dd", { hasText: /^Team$/ })).toBeVisible();

  await page.getByRole("link", { name: "Apps" }).filter({ visible: true }).first().click();
  await page.getByRole("searchbox").fill("netsuite");
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-apps.png` });

  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.getByText("Retired", { exact: true })).toBeVisible();
});

test("invite someone and pass the link on", async ({ page, browser }, info) => {
  const email = `lena-${info.project.name}@example.com`;
  await page.goto("/members");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role", { exact: true }).selectOption("Reviewer");
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = await page.getByLabel("Invitation link").inputValue();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-members.png`, fullPage: true });

  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const other = await theirs.newPage();
  await other.goto(link);
  await other.getByLabel("Your name").fill("Lena Fischer");
  await other.getByLabel("Password").fill("another long password");
  await check(other);
  await other.getByRole("button", { name: "Create account" }).click();
  await expect(other.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await other.goto("/members");
  await expect(other.getByText(email)).toBeVisible();
  await expect(other.getByText("Invite someone")).toBeHidden();
  await theirs.close();
});

test("the activity log shows the changes and that they're intact", async ({ page }, info) => {
  await page.goto("/activity");
  await expect(page.getByText(/checked, none altered/)).toBeVisible();
  await expect(page.getByText("Risk tier: business-critical to team").first()).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-activity.png` });
});

test("sign out, and get sent to sign in", async ({ browser }, info) => {
  // Its own session, so the shared one stays signed in.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(/sign-in$/);
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-sign-in.png` });
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("the wrong password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("don't match");
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await page.goto("/account");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-account.png`, fullPage: true });
  await page.getByLabel("Current password").fill("the wrong password");
  await page.getByLabel("New password").fill("a long test password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in$/);
  await context.close();
});
