import { totp } from "../../server/test/totp.ts";
import { allowCopying, check, expect, test } from "./check.ts";
import { emailedLink } from "./mail.ts";

test("sign up a company, let a colleague in, and delete it", async ({ browser }, info) => {
  const size = info.project.name;
  const [email, second] = [`ana@${size}-freight.example`, `ben@${size}-freight.example`];
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/${size}-${name}.png`, fullPage: true });
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Sign up with your work email" }).click();
  await page.getByLabel("Work email").fill("ana@gmail.com");
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("alert")).toContainText("Use your work email");
  await check(page);
  await shot("sign-up");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await check(page);

  await page.goto(emailedLink(email));
  await expect(page.getByLabel("Organization name")).toHaveValue(/Freight$/);
  await page.getByLabel("Your name").fill("Ana Ruiz");
  await page.getByLabel("Password", { exact: true }).fill("a long test password");
  await page.getByLabel("Confirm password").fill("a long test password");
  await check(page);
  await shot("create-organization");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const uri = (await page.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await page.getByLabel("6-digit code").fill(totp(uri));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("button", { name: "I saved them" }).click();

  await expect(page.getByRole("heading", { name: /^Set up / })).toBeVisible();
  await page.getByLabel(/^Only admins and reviewers/).check();
  await page.getByLabel(/^Only work emails can sign up/).check();
  await page.getByLabel(/^Don't test with real customer data/).check();
  await check(page);
  await shot("welcome");
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  const warning = page.getByRole("complementary", { name: "Sign-in warning" });
  await expect(warning).toBeVisible();
  await check(page);
  await shot("warning");

  await page.goto("/policies");
  await expect(page.getByRole("heading", { name: "Only work emails can sign up" })).toBeVisible();
  await expect(page.getByText("Keep passwords and keys out of the code")).toBeHidden();
  await page.getByRole("button", { name: "Add policy" }).click();
  await page.getByLabel("Policy", { exact: true }).fill("Use our colors");
  await page.getByLabel("What builders should do").fill("Take them from the design tokens.");
  await check(page);
  await page.getByRole("button", { name: "Add policy" }).click();
  await expect(page.getByRole("heading", { name: "Use our colors" })).toBeVisible();
  await page.getByRole("button", { name: "Delete Use our colors" }).click();
  await page.getByRole("button", { name: "Delete Use our colors for everyone" }).click();
  await expect(page.getByRole("heading", { name: "Use our colors" })).toBeHidden();
  await allowCopying(context);
  await page.getByRole("button", { name: "Copy for a coding agent" }).click();
  await expect(page.getByText(/^Copied 2 policies/)).toBeVisible();
  await check(page);
  await shot("policies");

  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const other = await theirs.newPage();
  await other.goto("/sign-up");
  await other.getByLabel("Work email").fill(second);
  await other.getByRole("button", { name: "Email me a link" }).click();
  await expect(other.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await other.goto(emailedLink(second));
  await other.getByRole("button", { name: "Ask to join" }).click();
  await expect(other.getByText(/^We told the admins/)).toBeVisible();
  await check(other);
  await other.screenshot({ path: `test-results/shots/${size}-ask.png` });

  await page.goto("/members");
  await expect(page.getByRole("heading", { name: "Asking to join" })).toBeVisible();
  await check(page);
  await shot("requests");
  await page.getByRole("button", { name: `Let ${second} in` }).click();
  await expect(page.getByText(/Send ben@.* this link yourself/)).toBeVisible();
  await other.goto(emailedLink(second));
  await other.getByLabel("Your name").fill("Ben Okafor");
  await other.getByLabel("Password", { exact: true }).fill("another long password");
  await other.getByLabel("Confirm password").fill("another long password");
  await other.getByRole("button", { name: "Create account" }).click();
  await expect(other.getByRole("complementary", { name: "Sign-in warning" })).toBeVisible();
  await expect(other.getByRole("link", { name: "Set up yours" })).toBeVisible();
  await theirs.close();

  await page.goto("/");
  await warning.getByRole("link", { name: "Require it" }).click();
  await page.getByLabel(/^Everyone/).check();
  await check(page);
  await shot("two-step-choice");
  await page.getByRole("button", { name: "Save choice" }).click();
  await expect(warning).toBeHidden();

  const name = (await page.getByRole("heading", { level: 1 }).textContent()) ?? "";
  await page.getByRole("button", { name: "Delete organization" }).click();
  await page.getByLabel(`Type ${name} to confirm`).fill(name);
  await page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(page.getByText(/has been deleted|You aren't in an organization/).first()).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "You aren't in an organization" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Set up an organization" })).toBeVisible();
  await check(page);
  await shot("no-organization");
  await context.close();
});

test("nothing on the page breaks our own security policy, and robots.txt is a real file", async ({ page }) => {
  await page.addInitScript(() => {
    const refused: string[] = [];
    Object.assign(window, { refused });
    document.addEventListener("securitypolicyviolation", (e) => refused.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { refused: string[] }).refused)).toEqual([]);
  const robots = await page.request.get("/robots.txt");
  expect(robots.headers()["content-type"]).toContain("text/plain");
  expect(await robots.text()).toContain("User-agent: *");
});
