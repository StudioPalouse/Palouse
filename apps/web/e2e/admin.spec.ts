import { check, expect, forgive, test } from "./check.ts";
import { emailedLink } from "./mail.ts";

const ADMIN = "http://localhost:3203";
test.use({ storageState: "test-results/staff.json" });

test("look after a customer from the admin portal", async ({ page, playwright, baseURL }, info) => {
  const size = info.project.name;
  const [email, name] = [`lee@${size}-orchards.example`, `Orchards ${size}`];
  const shot = (what: string) =>
    page.screenshot({ path: `test-results/shots/${size}-admin-${what}.png`, fullPage: true });
  // A customer signs up, without the clicking that sign-up.spec.ts already covers.
  const customer = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL ?? "" } });
  const send = (path: string, data: object) => customer.post(`/api${path}`, { data });
  expect((await send("/v1/sign-up", { email })).ok()).toBe(true);
  const token = emailedLink(email).split("#")[1];
  const password = "a long test password";
  const made = await send("/v1/sign-up/complete", { token, organizationName: name, name: "Lee Park", password });
  expect(made.status()).toBe(201);
  expect((await send("/auth/sign-in/email", { email, password })).ok()).toBe(true);
  const theirs = async () => (await customer.get("/api/v1/me")).json();
  expect((await theirs()).organizations).toHaveLength(1);

  await page.goto(ADMIN);
  await expect(page.getByText("Active organizations")).toBeVisible();
  await page.getByLabel("Search").fill(email);
  const list = page.getByRole("list", { name: "Organizations" }).getByRole("listitem");
  await expect(list).toHaveCount(1);
  await check(page);
  await page.getByLabel("Search").fill("");
  await expect(list.nth(1)).toBeVisible();
  await check(page);
  await shot("organizations");
  await page.getByLabel("Search").fill("nobody at all");
  await expect(page.getByText("No organization matches that")).toBeVisible();
  await page.getByLabel("Search").fill(`${size}-orchards`);
  await expect(list).toHaveCount(1);
  await list.getByRole("link").click();

  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Lee Park")).toBeVisible();
  await page.getByRole("button", { name: "Suspend" }).click();
  await page.getByLabel("Why").fill("Asked us to pause it");
  await check(page);
  await shot("suspend");
  await page.getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByText("Suspended", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Asked us to pause it")).toBeVisible();
  expect((await theirs()).organizations).toHaveLength(0);

  // What the customer sees meanwhile.
  const { cookies } = await customer.storageState();
  const context = await page
    .context()
    .browser()
    ?.newContext({ storageState: { cookies, origins: [] } });
  const closed = await context?.newPage();
  if (!closed) throw new Error("No browser");
  await closed.goto(baseURL ?? "");
  await expect(closed.getByRole("heading", { name: `${name} is suspended` })).toBeVisible();
  await check(closed);
  await closed.screenshot({ path: `test-results/shots/${size}-suspended.png` });
  await context?.close();

  await page.getByRole("button", { name: "Open again" }).click();
  await page.getByLabel("Why").fill("They're back");
  await page.getByRole("button", { name: "Open again" }).click();
  await expect(page.getByRole("button", { name: "Suspend" })).toBeVisible();
  expect((await theirs()).organizations).toHaveLength(1);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.getByLabel("Why").fill("Lost a laptop");
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(page.getByText("Lost a laptop")).toBeVisible();
  expect((await customer.get("/api/v1/me")).status()).toBe(401);
  await check(page);
  await shot("organization");

  const menu = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  await menu.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("link", { name }).first()).toBeVisible();
  // The daily clean-up ran when the server started.
  await expect(page.getByText("None failed in the last 90 days.")).toBeVisible();
  await check(page);
  await shot("activity");
  await menu.getByRole("link", { name: "Staff" }).click();
  const colleague = `${size}@studio.example`;
  await page.getByLabel("Name").fill(`Kai ${size}`);
  await page.getByLabel("Email").fill(colleague);
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(colleague)).toBeVisible();
  await check(page);
  await shot("staff");
  const person = page.getByRole("listitem").filter({ hasText: colleague });
  await person.getByRole("button", { name: "Remove access" }).click();
  await person.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText(colleague)).toBeHidden();
  await menu.getByRole("link", { name: "Account" }).click();
  await expect(page.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
  await check(page);
  await shot("account");
  await page.goto(`${ADMIN}/organizations/${crypto.randomUUID()}`);
  await expect(page.getByRole("alert")).toContainText("Organization not found");
  forgive("404");
  await customer.dispose();
});
