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
