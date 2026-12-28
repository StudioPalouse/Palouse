import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeZip } from "../../cli/src/zip.ts";
import { check, expect, test } from "./check.ts";

test("upload code that isn't on GitHub, and scan it", async ({ page }, info) => {
  const size = info.project.name;
  const box = await mkdtemp(join(tmpdir(), "palouse-e2e-"));
  await writeFile(join(box, "index.ts"), "export const hello = 1;\n");
  const zip = join(box, "exported.zip");
  await writeZip(box, ["index.ts"], zip);
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/${size}-${name}.png`, fullPage: true });

  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill(`Exported app ${size}`);
  await page.getByLabel("Risk tier").selectOption("team");
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("heading", { name: "Not on GitHub?" })).toBeVisible();

  // It says what it will send, and waits.
  await page.getByLabel("Zip with the app's code").setInputFiles(zip);
  await expect(page.getByText("Ready to send exported.zip, 1 KB.")).toBeVisible();
  await check(page);
  await shot("upload");
  await page.getByRole("button", { name: "Upload and scan" }).click();
  await expect(page.getByRole("heading", { name: "Scan a new version" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Uploaded code")).toBeVisible();
  await check(page);
  await shot("uploaded");

  await page
    .getByRole("link", { name: /^Scan from|new, / })
    .first()
    .click();
  await expect(page.getByText("Uploaded as a zip")).toBeVisible();
  await check(page);
  await shot("uploaded-scan");
});
