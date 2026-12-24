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

test("register, change and retire an app", async ({ page }, info) => {
  const name = `Invoice Matcher ${info.project.name}`;
  await page.goto("/");
  await page.getByRole("link", { name: "Add app" }).first().click();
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
  await page.getByRole("button", { name: "Add data" }).click();
  await page.getByLabel("Data source 1", { exact: true }).fill("NetSuite");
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
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in$/);
  await context.close();
});
