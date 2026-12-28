import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

test("send a folder from the command line", async ({ page, baseURL }, info) => {
  const name = `Pushed app ${info.project.name}`;
  const folder = await mkdtemp(join(tmpdir(), "palouse-e2e-"));
  await writeFile(join(folder, "index.ts"), "export const hello = 1;\n");
  await writeFile(join(folder, ".env"), "SECRET=stays-here\n");
  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Risk tier").selectOption("team");
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  const app = page.url();

  await page.goto("/account");
  const section = page.getByRole("region", { name: "API tokens" });
  await section.getByLabel("What is it for?").fill(name);
  await section.getByLabel("What can it do?").selectOption("Read and write");
  await section.getByRole("button", { name: "Make token" }).click();
  const token = await section.getByLabel(`Token for ${name}`).inputValue();

  const cli = fileURLToPath(new URL("../../cli/src/cli.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "push", folder, "--app", name, "--yes"], {
    env: { ...process.env, PALOUSE_TOKEN: token, PALOUSE_URL: baseURL },
  });
  expect(stdout).toContain("1 file, 1 KB");
  expect(stdout).toContain("because they hold settings: .env");
  expect(stdout).toMatch(/open findings:[\s\S]*src\/Notes\.tsx:5/);
  await page.goto(app);
  await expect(page.getByText("Uploaded code")).toBeVisible();
  await check(page);
});
