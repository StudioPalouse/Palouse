import type { Page } from "@playwright/test";
import { check, expect, test } from "./check.ts";
import { colleague, newcomer } from "./newcomer.ts";

test("an admin, a system's owner and a member each open every page they have", async ({ browser }, info) => {
  test.setTimeout(240_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Services/, /^Vendors/, /^Use cases/, /^Artifacts/, /^Security incidents/, /^AI gov/];
  const { page, context, errors, phone } = await newcomer(browser, size, "roles", modules);
  const heading = (on: Page, name: string, level = 1) => on.getByRole("heading", { name, level, exact: true });
  await expect(heading(page, "Overview")).toBeVisible();
  const olive = await colleague(browser, page, "Olive Hart", `olive@${size}-roles.example`, errors);
  const mia = await colleague(browser, page, "Mia Tran", `mia@${size}-roles.example`, errors);

  // The admin fills it in, with one record of each kind.
  const add = async (path: string, button: string, fields: Record<string, string>) => {
    await page.goto(path);
    for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
    if (path === "/artifacts/new") await page.getByLabel("System it's built on").selectOption("NetSuite");
    await page.getByRole("button", { name: button }).click();
    await expect(heading(page, Object.values(fields)[0] ?? "")).toBeVisible();
    return new URL(page.url()).pathname;
  };
  const system = await add("/systems/new", "Add system", { Name: "NetSuite", Description: "Books and invoices." });
  await page.getByRole("button", { name: "Add an owner" }).click();
  await page.getByLabel("Person").selectOption("Olive Hart");
  await page.getByRole("button", { name: "Add owner" }).click();
  await expect(page.getByRole("link", { name: "Olive Hart" })).toBeVisible();
  const other = await add("/systems/new", "Add system", { Name: "Zendesk" });
  const vendor = await add("/vendors/new", "Add vendor", { Name: "Lanewise" });
  const records = [
    system,
    other,
    await add("/services/new", "Add service", { Name: "Payroll run" }),
    vendor,
    await add("/teams/new", "Add team", { Name: "Dispatch" }),
    await add("/people/new", "Add person", { Name: "Tomas Reyes" }),
    await add("/use-cases/new", "Add use case", { Title: "Freight approvals" }),
    await add("/artifacts/new", "Add artifact", { Name: "Load approvals" }),
    await add("/incidents/new", "Add incident", { Title: "Sign-in keys stolen", Date: "2026-12-01" }),
  ];

  /** Everything in the person's menu, then every record. */
  const tour = async (on: Page, who: string) => {
    await on.goto(phone ? "/more" : "/");
    const bar = on.getByRole("navigation", { name: "Main" }).filter({ visible: true });
    // On a phone, the rest of the menu is on the More page.
    const places = phone ? [bar, on.getByRole("main")] : [bar];
    await expect(on.getByRole("link", { name: "Vendors", exact: true }).filter({ visible: true })).toBeVisible();
    const inMenu: string[] = [];
    for (const place of places) {
      const links = place.getByRole("link");
      inMenu.push(
        ...(await links.evaluateAll((all) => all.map((link) => new URL((link as HTMLAnchorElement).href).pathname))),
      );
    }
    const pages = [
      ...new Set([...inMenu, "/account", "/artifacts/new", "/use-cases/new", "/requests/ai/new", ...records]),
    ];
    for (const path of pages) {
      // Nobody opens pages this fast, so it's slowed down to stay under the limit on requests.
      const pause = on.waitForTimeout(2_500);
      await on.goto(path);
      const title = on.getByRole("heading", { level: 1 });
      await expect(title, `${who} at ${path}`).toBeVisible();
      await expect(title, `${who} at ${path}`).not.toHaveText(/^(We can't find that|That didn't load)$/);
      await on.waitForLoadState("networkidle");
      await check(on);
      await pause;
    }
    await on.goto(system);
    await expect(heading(on, "NetSuite")).toBeVisible();
    await on.screenshot({ path: `test-results/shots/${size}-roles-${who}.png`, fullPage: true });
    return inMenu;
  };
  const [, owners, members] = await Promise.all([tour(page, "admin"), tour(olive, "owner"), tour(mia, "member")]);
  expect(owners).toEqual(members);
  expect(members.filter((path) => /activity|import/.test(path))).toEqual([]);

  // From a vendor's page, an incident starts with that vendor. A system can turn out to be a service.
  await page.goto(vendor);
  await page.getByRole("link", { name: "Add incident" }).click();
  await expect(page.getByLabel("Vendor")).toHaveValue(vendor.split("/").at(-1) ?? "");
  await page.goto(`${other}/edit`);
  await page.getByLabel("List it under").selectOption("Services");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(heading(page, "Zendesk")).toBeVisible();
  await expect(page).toHaveURL(/\/services\//);

  // Olive looks after her own system, and nothing else.
  await olive.goto(system);
  await expect(heading(olive, "NetSuite")).toBeVisible();
  await expect(olive.getByRole("button", { name: "Delete", exact: true })).toBeHidden();
  await olive.getByRole("link", { name: "Edit" }).click();
  await olive.getByLabel("Description").fill("Books, invoices and payroll.");
  await olive.getByRole("button", { name: "Save" }).click();
  await expect(olive.getByText("Books, invoices and payroll.")).toBeVisible();
  await olive.getByRole("button", { name: "Post an update" }).click();
  await olive.getByLabel("How it is").selectOption("Down");
  await olive.getByLabel("What's happening").fill("Nobody can open invoices.");
  await olive.getByRole("button", { name: "Post", exact: true }).click();
  await expect(olive.getByRole("region", { name: "Status now" })).toContainText("Nobody can open invoices");

  // Mia sees that, and can't change anything.
  await mia.goto(system);
  await expect(mia.getByRole("region", { name: "Status now" })).toContainText("Nobody can open invoices");
  const readOnly = async (on: Page, path: string, name: string) => {
    await on.goto(path);
    await expect(heading(on, name)).toBeVisible();
    await expect(on.getByRole("link", { name: "Edit" })).toBeHidden();
    for (const button of ["Post an update", "Add an owner", "Delete"]) {
      await expect(on.getByRole("button", { name: button, exact: true })).toBeHidden();
    }
  };
  await readOnly(mia, system, "NetSuite");
  await readOnly(olive, other.replace("/systems/", "/services/"), "Zendesk");

  // The browser logs the answer from before signing in.
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
  for (const on of [olive, mia]) await on.context().close();
  await context.close();
});
