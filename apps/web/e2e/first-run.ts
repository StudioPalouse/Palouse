import { readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { totp } from "../../server/test/totp.ts";

test("the first admin joins from the link that setup prints", async ({ page }) => {
  const link = process.env.PALOUSE_INVITE_URL;
  if (!link) throw new Error("Set PALOUSE_INVITE_URL to the link printed by the migrate step");
  await page.goto(link);
  await expect(page).toHaveURL(/\/invite$/);
  await page.getByLabel("Your name").fill("Dana Whitlock");
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  // Admins can't get any further without two-step sign-in.
  await expect(page.getByRole("heading", { name: "Set up two-step sign-in" })).toBeVisible();
  await page.goto("/members");
  await expect(page).toHaveURL(/\/two-step$/);
  await page.getByLabel("Your password").fill("a long test password");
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
  await page.getByRole("button", { name: "Delete Don't test with real customer data" }).click();
  await expect(page.getByText("Keeping 5 policies")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/welcome.png", fullPage: true });
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  await page.context().storageState({ path: "test-results/admin.json" });
});
