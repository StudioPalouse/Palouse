import { check, expect, test } from "./check.ts";
import { colleague, newcomer } from "./newcomer.ts";

test("publish a design system, change it, and give a team its own", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const { page, context, errors, shot, phone, open } = await newcomer(browser, size, "design", [/^Systems/]);
  await open("Design systems");
  await expect(page.getByText("No design system yet.", { exact: false })).toBeVisible();
  await check(page);
  await page.getByRole("link", { name: "Add design system" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Ridgeline");
  await check(page);
  await shot("design-new");
  await page.getByRole("button", { name: "Add design system" }).click();
  await expect(page.getByRole("heading", { name: "Draft of version 1" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Colors" })).toContainText("color.primary");
  await expect(page.getByRole("region", { name: "Components" })).toContainText(
    "When not to use it: To go to another page",
  );
  await expect(page.getByRole("list", { name: "Hard to read" })).toBeHidden();
  await check(page);
  await shot("design-draft");
  const address = page.url();

  // Nobody else hears of it yet.
  const other = await colleague(browser, page, "Mia Fields", `mia@${size}-design.example`, errors);
  await other.goto("/design-systems");
  await expect(other.getByText("An admin can add one.", { exact: false })).toBeVisible();

  await page.goto(address);
  await page.getByLabel("What changed, and why?").fill("Our first one");
  await page.getByRole("button", { name: "Publish version 1" }).click();
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await expect(page.getByText("This is the default.", { exact: false })).toBeVisible();
  await other.reload();
  await other.getByRole("link", { name: /Ridgeline/ }).click();
  await expect(other.getByRole("heading", { name: "Ridgeline", level: 1 })).toBeVisible();
  await expect(other.getByText("What a coding agent gets")).toBeVisible();
  await expect(other.getByRole("link", { name: "Edit", exact: true })).toBeHidden();
  await check(other);

  const id = address.split("/").pop();
  if (phone) {
    // Written on a larger screen. A phone can read it, publish and go back.
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeHidden();
    await expect(page.getByText("Editing needs a larger screen.", { exact: false })).toBeVisible();
    await page.evaluate(async (path) => {
      const { content } = await (await fetch(path)).json();
      const tokens = content.tokens.map((t: { name: string }) =>
        t.name === "color.text" ? { ...t, value: "#9aa0a6" } : t,
      );
      await fetch(`${path}/draft`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: { ...content, tokens }, revision: null }),
      });
    }, `/api/v1/design-systems/${id}`);
    await page.reload();
  } else {
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    const text = page.getByLabel("Value, color.text", { exact: true });
    await text.fill("grey");
    await expect(page.getByText("Write a color like #0b6148")).toBeVisible();
    await check(page);
    await shot("design-mistake");
    await text.fill("#9aa0a6");
    await expect(page.getByRole("list", { name: "Hard to read" })).toContainText("color.text on color.background");
    await check(page);
    await shot("design-edit");
    // Leaving by accident doesn't lose the work.
    await page.getByRole("link", { name: "Ridgeline" }).click();
    await expect(page.getByText("You haven't saved your changes.")).toBeVisible();
    await page.getByRole("button", { name: "Stay here" }).click();
    await expect(text).toHaveValue("#9aa0a6");
    await page.getByRole("button", { name: "Add a component" }).click();
    const fresh = page.getByRole("group", { name: "Component 11" });
    await fresh.getByLabel("Instead of a plain").fill("progress");
    await fresh.getByLabel("Name").fill("Progress bar");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText("Say what it's for and how it works")).toBeVisible();
    await page
      .getByRole("group", { name: "Progress bar" })
      .getByLabel("What it's for and how it works")
      .fill("Shows how far along something is");
    // A drawing that could do more is refused, and says why.
    const choose = page.getByLabel("Add a logo or an icon");
    const svg = (text: string) =>
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 30">${text}</svg>`);
    const file = { mimeType: "image/svg+xml", name: "ridgeline.svg" };
    await choose.setInputFiles({ ...file, buffer: svg("<script>alert(1)</script>") });
    await expect(page.getByText("This SVG can't be used. It has <script> in it.", { exact: false })).toBeVisible();
    await choose.setInputFiles({ ...file, buffer: svg('<path d="M5 25 30 5l15 12L60 8l25 17z" fill="#eef0f2"/>') });
    const files = page.getByRole("region", { name: "Logos and icons" });
    await expect(files.getByLabel("Name")).toHaveValue("ridgeline");
    await files.getByLabel("Theme").selectOption("For the dark theme");
    await files.getByLabel("What it's for").fill("At the top of every page");
    await check(page);
    await shot("design-files");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("list", { name: "Changes" })).toContainText("the file ridgeline, for the dark theme");
    await expect(page.getByRole("list", { name: "Changes" })).toContainText("Added the component Progress bar");
  }
  await expect(page.getByRole("heading", { name: "Draft of version 2" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Changes" })).toContainText("#9aa0a6");
  await expect(page.getByRole("list", { name: "Hard to read" })).toContainText("color.text on color.background");
  await check(page);
  await shot("design-changes");
  await page.getByRole("button", { name: "Publish version 2" }).click();
  await expect(page.getByText("Version 2, live")).toBeVisible();

  // A team stays on the first one, and the page says it's behind.
  await page.goto("/teams/new");
  await page.getByLabel("Name", { exact: true }).fill("Field crew");
  await page.getByRole("button", { name: "Add team" }).click();
  await expect(page.getByRole("heading", { name: "Field crew", level: 1 })).toBeVisible();
  await expect(page.getByText("version 2.", { exact: false })).toBeVisible();
  await page.getByLabel("Which one").selectOption("Ridgeline");
  await page.getByLabel("Version", { exact: true }).selectOption("Stay on version 1");
  await expect(page.getByText("Version 2 is the newest.", { exact: false })).toBeVisible();
  await check(page);
  await shot("design-team");
  await page.goto(address);
  await expect(page.getByRole("list", { name: "Teams" })).toContainText("stays on version 1. It's behind");
  if (!phone) {
    await other.reload();
    const picture = other.getByRole("region", { name: "Logos and icons" }).locator("img");
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  }
  await shot("design-live");

  await page.getByRole("link", { name: /^Version 1/ }).click();
  await expect(page.getByRole("region", { name: "Compared with the live version" })).toBeVisible();
  await check(page);
  await shot("design-old");
  await page.getByRole("button", { name: "Go back to this version" }).click();
  await page.getByRole("button", { name: "Publish version 3" }).click();
  await expect(page.getByText("Version 3, live")).toBeVisible();
  await check(page);
  await page.goto("/activity");
  await expect(page.getByText("published a version of the design system").first()).toBeVisible();
  await shot("design-activity");
  const rest = errors.filter((e) => !e.includes("status of 401"));
  // The drawing that was refused, and nothing else.
  expect(rest).toEqual(phone ? [] : [expect.stringContaining("status of 400")]);
  await other.context().close();
  await context.close();
});
