import { expect, test } from "@playwright/test";

test("the first admin joins from the link that setup prints", async ({ page }) => {
  const link = process.env.PALOUSE_INVITE_URL;
  if (!link) throw new Error("Set PALOUSE_INVITE_URL to the link printed by the migrate step");
  await page.goto(link);
  await expect(page).toHaveURL(/\/invite$/);
  await page.getByLabel("Your name").fill("Dana Whitlock");
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  await page.context().storageState({ path: "test-results/admin.json" });
});
