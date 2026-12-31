import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

test("change the release rules, and go back", async ({ browser }, info) => {
  test.setTimeout(90_000);
  const size = info.project.name;
  // In an organization of its own, because the rules count for every app in one.
  const { page, context, errors, shot, phone } = await newcomer(browser, size, "rules", [/^Systems/]);
  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill("Load board");
  await page.getByLabel("Risk tier").selectOption("Business-critical");
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("heading", { name: "Load board", level: 1 })).toBeVisible();

  await page.goto("/policies");
  await page.getByRole("link", { name: "See the release rules" }).click();
  await expect(page.getByRole("heading", { name: "Release rules", level: 1 })).toBeVisible();
  await expect(page.getByText("These are the rules that Palouse comes with.", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "Personal" }).getByText("Nobody has to approve it.")).toBeVisible();
  await check(page);
  await shot("release-rules");
  const live: string = await page.evaluate(async () => (await (await fetch("/api/v1/policy")).json()).yaml);
  const without = live.replace("required: true", "required: false");

  if (phone) {
    // Written on a larger screen. A phone can read, compare and go back.
    await expect(page.getByRole("button", { name: "Change the rules" })).toBeHidden();
    await expect(page.getByText("Writing rules needs a larger screen.", { exact: false })).toBeVisible();
    const status = await page.evaluate(
      async (yaml) =>
        (
          await fetch("/api/v1/policy/versions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ yaml, note: "We trust each other", basedOn: null }),
          })
        ).status,
      without,
    );
    expect(status).toBe(201);
  } else {
    await page.getByRole("button", { name: "Change the rules" }).click();
    const text = page.getByRole("textbox", { name: "Rules as YAML" });
    await expect(page.getByRole("heading", { name: "Nothing changed yet" })).toBeVisible();
    await text.fill(live.replace("stale-scan", "stale-scam"));
    await expect(page.getByRole("heading", { name: "The rules have a mistake" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish version 1" })).toBeDisabled();
    await page.getByRole("button", { name: "Line 11" }).click();
    await expect(text).toBeFocused();
    await check(page);
    await shot("release-rules-mistake");
    await text.fill(without);
    await expect(page.getByRole("heading", { name: "Publishing changes 1 app" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Apps that would change" })).toContainText("Load board");
    await check(page);
    await shot("release-rules-draft");
    // Looking at something else doesn't lose the draft.
    await page.reload();
    await expect(text).toHaveValue(without);
    await page.getByLabel("Why are you changing the rules?").fill("We trust each other");
    await page.getByRole("button", { name: "Publish version 1" }).click();
    await expect(page.getByText("Version 1 is live, and counts for every app.")).toBeVisible();
  }

  await page.goto("/release-rules");
  await expect(page.getByText("We trust each other")).toBeVisible();
  await check(page);
  await shot("release-rules-versions");
  await page.getByRole("link", { name: "The rules that Palouse comes with" }).click();
  await expect(page.getByRole("heading", { name: "Compared with the live rules" })).toBeVisible();
  await check(page);
  await shot("release-rules-compare");
  await page.getByRole("button", { name: "Go back to this version" }).click();
  await expect(page.getByRole("heading", { name: "Publishing changes 1 app" })).toBeVisible();
  await check(page);
  await shot("release-rules-back");
  await page.getByLabel("Why are you changing the rules?").fill("Back to the start");
  await page.getByRole("button", { name: "Publish version 2" }).click();
  await expect(page.getByText("Version 2 is live, and counts for every app.")).toBeVisible();
  await check(page);
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
  await context.close();
});
