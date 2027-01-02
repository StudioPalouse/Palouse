import { spawnSync } from "node:child_process";
import { check, expect, test } from "./check.ts";
import { colleague, newcomer } from "./newcomer.ts";

/** Moves an app's date, as if that much time had passed, and has the job that asks about it run now. */
function dueIn(appId: string, days: number) {
  if (!/^[0-9a-f-]{36}$/.test(appId)) throw new Error(`Not an app: ${appId}`);
  const sql = `update app set review_due_at = now() + interval '${days} days' where id = '${appId}';
    update job set run_at = now() where type = 'app_review' and payload->>'appId' = '${appId}' and finished_at is null;`;
  const args = ["exec", "palouse-e2e-db-1", "psql", "-U", "palouse", "-v", "ON_ERROR_STOP=1", "-c", sql];
  const { status, stderr } = spawnSync("docker", args, { encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
}

test("an app's owner is asked if it's still needed, and hands over when they leave", async ({ browser }, info) => {
  test.setTimeout(150_000);
  const size = info.project.name;
  const { page, context, errors, shot, phone } = await newcomer(browser, size, "owners", [/^Systems/]);
  const looks = async (name: string) => {
    await check(page);
    await shot(name);
  };
  const member = await colleague(browser, page, "Ben Okafor", `ben@${size}-owners.example`, errors);

  const add = async (name: string) => {
    await page.goto("/apps/new");
    await page.getByRole("link", { name: /by hand|without/i }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Owner").selectOption({ label: "Ben Okafor" });
    await page.getByLabel("Risk tier").selectOption({ label: "Team" });
    await page.getByRole("button", { name: "Add app" }).click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    return page.url().split("/").at(-1) ?? "";
  };
  const invoices = await add("Invoice matcher");
  const board = await add("Load board");

  // The job asks the owner, who says yes.
  dueIn(invoices, 5);
  // Jobs wait for the next minute, unless something wakes them. Saving an app does.
  await page.goto(`/apps/${board}/edit`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Load board", level: 1 })).toBeVisible();
  await expect(async () => {
    await member.goto("/");
    await expect(member.getByRole("button", { name: "Notifications, 3 unread" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await member.getByRole("button", { name: /^Notifications/ }).click();
  await member.getByRole("link", { name: /^Is Invoice matcher still needed\?/ }).click();
  await expect(member.getByRole("heading", { name: "Is this app still needed?" })).toBeVisible();
  await check(member);
  await member.screenshot({ path: `test-results/shots/${size}-still-needed.png`, fullPage: true });
  await member.getByRole("button", { name: "Yes, keep it" }).click();
  await expect(member.getByRole("heading", { name: "Is this app still needed?" })).toBeHidden();
  await expect(member.getByText(/^Next answer due/)).toBeVisible();

  await member.context().close();

  // They leave. One app goes to someone else, and the other waits.
  await page.goto("/members");
  await page.getByRole("button", { name: "Remove Ben Okafor" }).click();
  await expect(page.getByText(/They own 2 apps\./)).toBeVisible();
  await page.getByLabel("New owner of Invoice matcher").selectOption({ label: "Cleo Marsh" });
  await expect(page.getByText("One app will show that it needs an owner.")).toBeVisible();
  await looks("remove-member");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("ben@", { exact: false })).toBeHidden();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Apps that need an owner (1)" })).toBeVisible();
  await page.goto("/apps");
  await page.getByRole("button", { name: "Needs an owner (1)" }).click();
  await expect(page).toHaveURL(/#needs-owner$/);
  const list = phone ? page.getByRole("list", { name: "Apps" }) : page.getByRole("table", { name: "Apps" });
  await expect(list.getByText("Ben Okafor (has left)")).toBeVisible();
  await expect(list.getByText("Invoice matcher")).toBeHidden();
  await looks("needs-owner");
  await list.getByRole("link", { name: /Load board/ }).click();
  await expect(page.getByRole("heading", { name: "This app needs an owner" })).toBeVisible();
  await looks("app-needs-owner");
  await page.getByRole("link", { name: "Choose an owner" }).click();
  // The page before this one has a section about an owner, so look for the field itself.
  await page.getByRole("combobox", { name: "Owner", exact: true }).selectOption({ label: "Cleo Marsh" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "This app needs an owner" })).toBeHidden();

  // An admin changes how often that is.
  await page.goto("/organization");
  const setting = page.locator("#reviews");
  await setting.getByLabel("Team").fill("60");
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/organization"));
  await setting.getByRole("button", { name: "Save days" }).click();
  expect((await saved).status()).toBe(204);
  await page.reload();
  await expect(setting.getByLabel("Team")).toHaveValue("60");
  await looks("review-days");

  // Signing up starts signed out.
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
  await context.close();
});
