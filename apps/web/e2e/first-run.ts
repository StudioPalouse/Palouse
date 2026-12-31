import { readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { totp } from "../../server/test/totp.ts";
import { emailedLink } from "./mail.ts";

test("the first admin joins from the link that setup prints", async ({ page }) => {
  const link = process.env.PALOUSE_INVITE_URL;
  if (!link) throw new Error("Set PALOUSE_INVITE_URL to the link printed by the migrate step");
  await page.goto(link);
  await expect(page).toHaveURL(/\/invite$/);
  await expect(page.getByRole("heading", { name: "Set up your organization" })).toBeVisible();
  // Guessed from admin@example.com, because nobody named it in the settings.
  await expect(page.getByLabel("Organization name")).toHaveValue("Example");
  await page.getByLabel("Organization name").fill("Ridgeline Freight");
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/name-organization.png", fullPage: true });
  await page.getByLabel("Your name").fill("Dana Whitlock");
  await page.getByLabel("Password", { exact: true }).fill("a long test password");
  await page.getByLabel("Confirm password").fill("a long test passwrod");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("The passwords don't match")).toBeVisible();
  await expect(page).toHaveURL(/\/invite$/);
  await page.getByLabel("Confirm password").fill("a long test password");
  await page.getByRole("button", { name: "Create organization" }).click();
  // Admins can't get any further without two-step sign-in.
  await expect(page.getByRole("heading", { name: "Set up two-step sign-in" })).toBeVisible();
  await page.goto("/members");
  await expect(page).toHaveURL(/\/two-step$/);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/two-step-setup.png", fullPage: true });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  const uri = (await page.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await page.getByLabel("6-digit code").fill(totp(uri));
  await page.getByRole("button", { name: "Turn on" }).click();
  const list = page.getByRole("list", { name: "Backup codes" }).getByRole("listitem");
  await expect(list).toHaveCount(10);
  const codes = await list.allTextContents();
  await page.screenshot({ path: "test-results/shots/two-step-codes.png", fullPage: true });
  writeFileSync("test-results/admin-codes.json", JSON.stringify({ uri, codes }));
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download codes" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("palouse-backup-codes.txt");
  const saved = readFileSync(await file.path(), "utf8");
  for (const code of codes) expect(saved).toContain(code);
  await page.getByRole("button", { name: "I saved them" }).click();
  await expect(page.getByRole("heading", { name: "Set up Ridgeline Freight" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(10);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await page.getByLabel(/^Keep passwords and keys out of the code/).check();
  await expect(page.getByText("Adding 1 policy")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/welcome.png", fullPage: true });
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  await expect(page).toHaveURL(/\/ridgeline-freight$/);

  await page.goto("/organization");
  await page.getByRole("button", { name: "Turn on AI review" }).click();
  await expect(page.getByRole("button", { name: "Turn off AI review" })).toBeVisible();
  await page.getByRole("button", { name: "Read new code too" }).click();
  await expect(page.getByRole("button", { name: "Stop reading new code" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/ai-review-setting.png", fullPage: true });
  await page.context().storageState({ path: "test-results/admin.json" });
});

/** All the phone tests as one person and all the desktop ones as another, so neither reaches the request limit. */
test("a second admin joins, for the phone tests", async ({ browser }) => {
  const first = await (await browser.newContext({ storageState: "test-results/admin.json" })).newPage();
  await first.goto("/members");
  await first.getByLabel("Email").fill("second-admin@example.com");
  await first.getByLabel("Role", { exact: true }).selectOption("Admin");
  await first.getByRole("button", { name: "Send invitation" }).click();
  const link = await first.getByLabel("Invitation link").inputValue();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel("Your name").fill("Sam Ortiz");
  await page.getByLabel("Password", { exact: true }).fill("a long test password");
  await page.getByLabel("Confirm password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const uri = (await page.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await page.getByLabel("6-digit code").fill(totp(uri));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("button", { name: "I saved them" }).click();
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await context.storageState({ path: "test-results/admin-phone.json" });
});

test("the first person opens the admin portal", async ({ page }) => {
  const email = "jo@studio.example";
  await page.goto("http://localhost:3203/staff");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText("Palouse Admin", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  await expect.poll(() => emailedLink(email, "admin")).not.toBe("");
  await page.goto(emailedLink(email, "admin"));
  await page.getByLabel("New password").fill("a long staff password");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText(/^Your password is changed/)).toBeVisible();
  await page.getByRole("link", { name: "Go to sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long staff password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Set up two-step sign-in" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Skip/ })).toBeHidden();
  await page.getByRole("button", { name: "Continue" }).click();
  const uri = (await page.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await page.getByLabel("6-digit code").fill(totp(uri));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("button", { name: "I saved them" }).click();
  await expect(page.getByRole("heading", { name: "Organizations", level: 1 })).toBeVisible();
  await page.context().storageState({ path: "test-results/staff.json" });
});
