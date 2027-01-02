import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

const csv = (lines: string[]) => ({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(lines.join("\r\n")) });
async function download(page: Page, name: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name }).click()]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
}

test("fill the list from setup, a file and Microsoft Entra, then export it", async ({ browser }, info) => {
  test.setTimeout(90_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Services/, /^Vendors/];
  const { page, context, errors, shot, menu } = await newcomer(browser, size, "import", modules, "stay");
  const heading = (name: string, level = 1) => page.getByRole("heading", { name, level, exact: true });

  // Setup goes on to the list of systems, and then to the team.
  await page.getByLabel("Search well-known systems").fill("confluence");
  await page.getByRole("checkbox", { name: /^Confluence/ }).check();
  await check(page);
  await shot("setup-systems");
  await page.getByRole("button", { name: "Add them" }).click();
  await expect(heading("Invite your team")).toBeVisible();
  await check(page);
  const [good, bad] = [`tomas@${size}-import.example`, `lena@${size}`];
  await page.getByLabel("Email addresses").fill(`${good}, ${bad}`);
  await page.getByRole("button", { name: "Invite 2 people" }).click();
  await expect(page.getByLabel(`Invitation link for ${good}`)).toHaveValue(/\/invite#/);
  // The one that's wrong stays, to fix.
  await expect(page.getByRole("alert")).toContainText(bad);
  await expect(page.getByLabel("Email addresses")).toHaveValue(bad);
  await check(page);
  await shot("setup-team");
  await page.getByRole("button", { name: "Finish", exact: true }).click();

  await expect(heading("Home")).toBeVisible();
  const steps = page.getByRole("region", { name: "Getting started" });
  await expect(steps.getByText("(done)")).toHaveCount(2);
  await expect(steps.getByText(/^1 has no owner yet/)).toBeVisible();
  await check(page);
  await shot("getting-started");

  // A file with a mistake changes nothing.
  await menu.getByRole("link", { name: "Systems", exact: true }).click();
  await page.getByRole("link", { name: "Import", exact: true }).click();
  await expect(heading("Import and export")).toBeVisible();
  await check(page);
  await shot("import");
  const head = "Name,Kind,Vendor,Stage,Owners,Cost center";
  const good1 = "Confluence,,,,Tomas Reyes <tomas@example.com> (Business owner),5";
  const wrong = [head, good1, "Payroll,Service,ADP,Someday,Lena Fox,9"];
  await page.getByLabel("CSV file", { exact: true }).setInputFiles(csv(wrong));
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByText("1 row to fix. Nothing was imported.")).toBeVisible();
  await expect(page.getByText(/^Lifecycle: "Someday" isn't one of/)).toBeVisible();
  await expect(page.getByText("Columns that aren't imported: Cost center.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Import \d/ })).toBeHidden();
  await check(page);
  await shot("import-problem");

  await page
    .getByLabel("CSV file", { exact: true })
    .setInputFiles(csv([head, good1, "Payroll,Service,ADP,Active,Lena Fox,9"]));
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByText("Ready to import. Nothing has changed yet.")).toBeVisible();
  await check(page);
  await shot("import-preview");
  await page.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(page.getByText("Imported 1 new row and 1 change.")).toBeVisible();
  await check(page);

  // What's exported comes back in with nothing to change.
  const file = await download(page, "Download systems and services");
  expect(file.name).toMatch(/^palouse-systems-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(file.text).toContain("Tomas Reyes <tomas@example.com> (Business owner)");
  await page.getByLabel("CSV file", { exact: true }).setInputFiles(csv([file.text]));
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByText("Everything in this file is already here.")).toBeVisible();
  expect((await download(page, "Download a template")).text).toMatch(/^\uFEFF?Name,Kind,Vendor/);

  // Microsoft Entra, there and back.
  await page.getByRole("button", { name: "Connect Microsoft Entra ID" }).click();
  await expect(page).toHaveURL(/\/import\?entra=connected$/);
  await expect(page.getByText(/^Connected to tenant 11111111/)).toBeVisible();
  await page.getByRole("button", { name: "Look for apps" }).click();
  await expect(page.getByText(/^Found 4 apps to choose from/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Slack/ })).toBeChecked();
  await page.getByRole("checkbox", { name: /^Load planner/ }).check();
  await check(page);
  await shot("entra-apps");
  await page.getByRole("button", { name: "Add 2 systems" }).click();
  await expect(page.getByText("Added 2 systems.")).toBeVisible();
  await page.getByRole("button", { name: "Disconnect Microsoft Entra ID" }).click();
  await check(page);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connect Microsoft Entra ID" })).toBeVisible();

  await menu.getByRole("link", { name: "Systems", exact: true }).click();
  for (const name of [/^Confluence/, /Load planner/, /Slack/]) {
    await expect(page.getByRole("link", { name }).filter({ visible: true })).toBeVisible();
  }
  // The browser logs the answer from before signing up, and the address that was wrong on purpose.
  expect(errors.filter((e) => !/status of 40[01]/.test(e))).toEqual([]);
  await context.close();
});
