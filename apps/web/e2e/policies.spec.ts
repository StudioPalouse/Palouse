import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeZip } from "../../cli/src/zip.ts";
import { check, expect, test } from "./check.ts";
import { colleague, newcomer } from "./newcomer.ts";

test("a policy starts from a topic, and a colleague's suggestion becomes its next version", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const { page, context, errors, shot } = await newcomer(browser, size, "policies", [/^Systems/]);
  const looks = async (name: string) => {
    await check(page);
    await shot(name);
  };

  await page.goto("/policies");
  await expect(page.getByText(/^No policies yet/)).toBeVisible();
  await page.getByRole("link", { name: "Add policy" }).click();
  await looks("policy-topics");
  await page.getByRole("button", { name: /^Authentication/ }).click();
  await expect(page.getByText(/^Which service do people inside/)).toBeVisible();
  await page.getByLabel("Title").fill("Signing in");
  await page.getByLabel("What builders should do").fill("Everyone signs in with Entra ID.\nAsk IT for a registration.");
  await page.getByRole("button", { name: "Add something to use" }).click();
  const use = page.getByRole("group", { name: "Use 1" });
  await use.getByLabel("Name").fill("Microsoft's library");
  await use.getByLabel("Package").fill("@azure/msal-browser");
  await page.getByRole("button", { name: "Add something to avoid" }).click();
  // Left empty, so it's left out.
  await page.getByRole("button", { name: "Add something to avoid" }).click();
  await page.getByRole("group", { name: "Avoid 1" }).getByLabel("Name").fill("Your own password form");
  await page.getByText("Risk tiers").click();
  await page.getByLabel("Business-critical").check();
  await page.getByLabel(/^Required/).check();
  await page.getByLabel("Note", { exact: true }).fill("Our first one");
  await looks("policy-form");
  await page.getByRole("button", { name: "Publish" }).click();

  await expect(page.getByRole("heading", { name: "Signing in", level: 1 })).toBeVisible();
  await expect(page.getByText(/^Version 1\. Published by Cleo Marsh/)).toBeVisible();
  await expect(page.getByRole("list", { name: "What to use and avoid" }).getByRole("listitem")).toHaveCount(2);
  await looks("policy");

  const member = await colleague(browser, page, "Ben Okafor", `ben@${size}-policies.example`, errors);
  await member.goto("/policies");
  await member.getByRole("link", { name: /^Signing in/ }).click();
  await member.getByRole("link", { name: "Suggest a change" }).click();
  await member.getByLabel("What builders should do").fill("Everyone signs in with Entra ID.\nAsk the platform team.");
  await member.getByLabel("Why?").fill("IT doesn't do this anymore.");
  await member.getByRole("button", { name: "Send suggestion" }).click();
  await expect(member.getByRole("heading", { name: "What publishing changes" })).toBeVisible();
  await expect(member.getByRole("button", { name: "Publish" })).toBeHidden();

  // Meanwhile the admin changes something else, which publishing the suggestion has to keep.
  await page.goto("/policies");
  await page.getByRole("link", { name: /^Signing in Everyone/ }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Title").fill("Sign-in");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText(/^Version 2\. Published/)).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await page.getByRole("link", { name: /^A suggestion for the policy "Signing in"/ }).click();
  await expect(
    page.getByText(/version 2 is live now\. Title changed since\. Publishing this keeps that/),
  ).toBeVisible();
  await expect(page.getByText("Ask the platform team.")).toBeVisible();
  await looks("policy-suggestion");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("heading", { name: "Sign-in", level: 1 })).toBeVisible();
  await expect(page.getByText(/^Version 3\. Published/)).toBeVisible();
  await expect(page.getByLabel("What it says").getByText(/Ask the platform team/)).toBeVisible();

  await page.getByRole("link", { name: /^Version 1 Our first one/ }).click();
  await expect(page.getByRole("heading", { name: /^What going back would change/ })).toBeVisible();
  await looks("policy-version");
  await page.getByRole("button", { name: "Go back to this version" }).click();
  await expect(page.getByText(/^Version 4\. Published/)).toBeVisible();

  await member.goto("/policies");
  await member.getByRole("link", { name: "Suggest a policy" }).click();
  await member.getByRole("button", { name: "Something else" }).click();
  await member.getByLabel("Title").fill("Dark mode");
  await member.getByLabel("What builders should do").fill("Every app has one.");
  await member.getByLabel("Why?").fill("I like it.");
  await member.getByRole("button", { name: "Send suggestion" }).click();
  await expect(member.getByRole("heading", { name: "Dark mode", level: 1 })).toBeVisible();

  await page.goto("/policies");
  await expect(page.getByRole("heading", { name: "Suggestions waiting for you (1)" })).toBeVisible();
  await looks("policies-waiting");
  await page.getByRole("searchbox", { name: "Search policies" }).fill("msal");
  await expect(page.getByRole("link", { name: /^Signing in/ })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search policies" }).fill("payroll");
  await expect(page.getByText('No policy has "payroll" in it.')).toBeVisible();

  // As if an agent had sent it.
  await page.route("**/api/v1/standard-proposals/*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: "Codex" } });
  });
  await page.getByRole("link", { name: /^Dark mode/ }).click();
  await expect(page.getByText(/suggested by the agent Codex, working for Ben Okafor/)).toBeVisible();
  await expect(page.getByText(/^A coding agent wrote this/)).toBeVisible();
  await looks("policy-agent");
  await page.unroute("**/api/v1/standard-proposals/*");
  await page.getByRole("button", { name: "Decline" }).click();
  await page.getByLabel("Why not?").fill("Not something to require.");
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByRole("heading", { name: "Declined" })).toBeVisible();
  await member.reload();
  await expect(member.getByText("Not something to require.")).toBeVisible();

  await page.goto("/policies");
  await page.getByRole("link", { name: /^Signing in/ }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(page.getByText(/^No policies yet/)).toBeVisible();

  await member.context().close();
  await context.close();
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
});

test("a policy with checks shows which apps break it", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const { page, context, errors, shot } = await newcomer(browser, info.project.name, "policy-checks", [/^Systems/]);
  const looks = async (name: string) => {
    await check(page);
    await shot(name);
  };
  const box = await mkdtemp(join(tmpdir(), "palouse-e2e-"));
  await writeFile(join(box, "index.ts"), "export const hello = 1;\n");
  const zip = join(box, "notes.zip");
  await writeZip(box, ["index.ts"], zip);
  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill("Notes");
  await page.getByLabel("Risk tier").selectOption("team");
  await page.getByRole("button", { name: "Add app" }).click();
  const scan = async () => {
    await page.getByLabel("Zip with the app's code").setInputFiles(zip);
    await page.getByRole("button", { name: "Upload and scan" }).click();
  };
  await scan();
  await expect(page.getByRole("heading", { name: "Scan a new version" })).toBeVisible({ timeout: 30_000 });
  const app = page.url();

  await page.goto("/policies");
  await page.getByRole("link", { name: "Add policy" }).click();
  await page.getByRole("button", { name: "Something else" }).click();
  await page.getByLabel("Title").fill("Showing Markdown");
  await page.getByLabel("What builders should do").fill("Use our own component, which cleans it first.");
  await page.getByRole("button", { name: "Add a check" }).click();
  const one = page.getByRole("group", { name: "Check 1" });
  await one.getByLabel("Names").fill("marked\nshowdown\n");
  await one.getByLabel("Severity").selectOption("High");
  await page.getByRole("button", { name: "Add a check" }).click();
  const two = page.getByRole("group", { name: "Check 2" });
  await two.getByLabel("An app that follows it").selectOption("forbid_host");
  await two.getByLabel("Names").fill("https://example.com");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await two.getByLabel("Names").fill("*.example.com");
  // Left empty, so it's left out.
  await page.getByRole("button", { name: "Add a check" }).click();
  const preview = page.getByRole("region", { name: "Apps that would break it" });
  await expect(preview.getByText("1 app of the 1 that it's for")).toBeVisible();
  await expect(preview.getByRole("listitem")).toHaveText("Notes: marked");
  await looks("policy-checks-form");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("heading", { name: "Showing Markdown", level: 1 })).toBeVisible();
  await expect(page.getByText("marked, showdown", { exact: true })).toBeVisible();
  await expect(page.getByText(/^None that Palouse knows of/)).toBeVisible();
  const policy = page.url();

  await page.goto(app);
  await scan();
  await expect(
    page.getByText(/Policies that the app doesn.t follow \(1\)\. 1 policy check couldn.t be done/).first(),
  ).toBeVisible({
    timeout: 30_000,
  });
  await looks("policy-checks-app");
  await page.goto(policy);
  const apps = page.getByRole("region", { name: "Apps that break it or couldn't be checked" });
  await expect(apps.getByRole("link", { name: /^Notes 1 finding\. Not everything could be checked/ })).toBeVisible();
  await looks("policy-checks");
  await page.goto("/policies");
  await expect(page.getByRole("link", { name: /^Showing Markdown/ })).toContainText("1 app breaks it");
  await looks("policy-checks-list");

  await page.goto("/findings");
  await page.getByRole("searchbox").fill("Breaks a policy");
  await page.getByRole("link", { name: /Showing Markdown: marked/ }).click();
  await expect(page.getByText(/^The app asks for marked\.\s+The policy says: Use our own component/)).toBeVisible();
  await looks("policy-checks-finding");
  await page.getByRole("link", { name: "Read the policy" }).click();
  // The finding's own title starts with the policy's name, so look for what only the next page has.
  await expect(page.getByRole("heading", { name: "Version 1", level: 1 })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Showing Markdown", exact: true })).toBeVisible();
  await expect(page.getByText("marked, showdown", { exact: true })).toBeVisible();

  await context.close();
  expect(errors.filter((e) => !/status of 40[01]/.test(e))).toEqual([]);
});
