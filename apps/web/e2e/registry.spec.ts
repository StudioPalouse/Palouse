import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { Locator } from "@playwright/test";

import { totp } from "../../server/test/totp.ts";
import { allowCopying, check, expect, forgive, problems, test } from "./check.ts";

/** Both screen sizes share one Palouse, so they add different repos. */
const REPO = {
  desktop: {
    name: "Invoice matcher",
    link: "https://github.com/ridgeline/invoice-matcher",
    builder: "Lovable",
    system: "NetSuite",
  },
  phone: {
    name: "Rate lookup",
    link: "https://github.com/ridgeline/tools/tree/main/apps/rate-lookup",
    builder: "Claude Code",
    system: "Snowflake",
  },
};

test("connect GitHub and add an app from its repo", async ({ page }, info) => {
  const repo = REPO[info.project.name as keyof typeof REPO];
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${name}.png`, fullPage: true });
  await page.goto("/");
  await page.getByRole("link", { name: "Add app" }).first().click();
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(page.getByText("GitHub is connected")).toBeVisible();
  await expect(page).toHaveURL(/\/ridgeline-freight\/apps\/new\?github=connected$/);
  await expect(page.getByRole("button", { name: "Add ridgeline/invoice-matcher" })).toBeVisible();
  await check(page);
  await shot("repo");

  if (info.project.name === "desktop") {
    await page.getByRole("button", { name: "Add ridgeline/invoice-matcher" }).click();
  } else {
    await page.getByLabel("Link to the repo").fill(repo.link);
    await page.getByRole("button", { name: "Read repo" }).click();
  }
  await expect(page.getByText(/Read from main at c0ffee/)).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(repo.name);
  await expect(page.getByLabel("Built with")).toHaveValue(repo.builder.toLowerCase().replace(" ", "-"));
  await check(page);
  await shot("found");
  await page.getByLabel("Owner", { exact: true }).selectOption("Add Tomas Reyes");
  await page.getByLabel("Risk tier").selectOption("Team");
  const allowed = page.getByLabel(/I'm allowed/);
  if (await allowed.isVisible()) await allowed.check();
  for (const field of await page.getByLabel(/^How sensitive/).all()) await field.selectOption("Confidential");
  await page.getByRole("button", { name: "Add app" }).click();

  await expect(page.getByRole("heading", { name: repo.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^ridgeline\// })).toBeVisible();
  await expect(page.getByText(/Found: /).first()).toBeVisible();
  await check(page);
  await shot("from-repo");

  await page.goto("/apps/new");
  await page.getByLabel("Link to the repo").fill(repo.link);
  await page.getByRole("button", { name: "Read repo" }).click();
  await expect(page.getByText("already registered as")).toBeVisible();

  await page.goto("/systems");
  const system = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: repo.system, exact: true }) });
  await expect(system.getByRole("link", { name: repo.name })).toBeVisible();
  await check(page);
  await shot("systems");
});

test("scan an app and follow a finding", async ({ page }, info) => {
  // A long one, which has run out of time on a busy machine.
  test.setTimeout(90_000);
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${name}.png`, fullPage: true });
  await page.goto("/");
  await page
    .getByRole("link", { name: new RegExp(`^${REPO[info.project.name as keyof typeof REPO].name}`) })
    .filter({ visible: true })
    .click();
  await page.getByRole("button", { name: "Scan", exact: true }).click();
  await expect(page.getByRole("button", { name: "Scanning" })).toBeDisabled();
  await expect(page.getByRole("list", { name: "Scan progress" }).locator("[aria-current=step]")).toHaveText(
    /^Check the code/,
  );
  await shot("scanning");
  await check(page);
  // Shows up without a reload.
  await expect(page.getByText(/^(Blocked|Passed|Needs review)$/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Scan again" })).toBeEnabled();
  await expect(page.getByText(/Open findings: /)).toBeVisible();
  await expect(page.getByRole("heading", { name: /^May affect the live app/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Build and test only/ })).toBeVisible();
  await page.getByText(/marked 0.3.5 has 6 known flaws/).click();
  await expect(page.getByText(/^Fix now. Update to marked/)).toBeVisible();
  await check(page);
  await shot("scanned");

  // What the code uses is only a suggestion until someone answers.
  const systems = page.getByRole("region", { name: "Systems it uses" });
  await expect(systems.getByText("Found: api.twilio.com in src/api.ts, line 12")).toBeVisible();
  await systems.getByRole("button", { name: "Zendesk isn't used" }).click();
  await expect(systems.getByText(/^Zendesk won't be suggested again/)).toBeVisible();
  await systems.getByRole("button", { name: "Add Twilio" }).click();
  await systems.getByLabel("How sensitive is its data?").selectOption("Regulated");
  await check(page);
  await shot("seen-systems");
  await systems.getByRole("button", { name: "Add Twilio" }).click();
  await expect(systems.getByText("Twilio added.")).toBeVisible();
  await systems.getByText(/other address(es)? it calls$/).click();
  await systems.getByRole("button", { name: `Name ${info.project.name}.ridgeline.net` }).click();
  await systems.getByLabel("Which system is it?").fill(`Dispatch ${info.project.name}`);
  await systems.getByLabel("How sensitive is its data?").selectOption("Internal");
  await check(page);
  await shot("name-address");
  await systems.getByRole("button", { name: "Save" }).click();
  await expect(systems.getByText(`Dispatch ${info.project.name} added.`)).toBeVisible();
  await check(page);

  // The repo has an old copy of our part. People get a new one, in the file they have.
  const forAgents = page.getByRole("region", { name: "For coding agents" });
  await expect(forAgents.getByText(/^AGENTS.md is out of date/)).toBeVisible();
  const appPage = page.url();
  await forAgents.getByRole("link", { name: "Get the new files" }).click();
  await expect(page.getByRole("heading", { name: "Files for coding agents", level: 1 })).toBeVisible();
  const most = page.getByRole("region", { name: "Most coding agents" });
  await most.getByText("See what's in it").click();
  await expect(most.getByText(/palouse:start from=[0-9a-f]{16}/)).toBeVisible();
  await check(page);
  await shot("agent-files");
  const made = page.waitForEvent("download");
  await most.getByLabel("Your AGENTS.md").setInputFiles({
    name: "AGENTS.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Our notes\n\nRun the tests first.\n"),
  });
  const saved = readFileSync(await (await made).path(), "utf8");
  expect(saved).toMatch(/^# Our notes\n\nRun the tests first\.\n\n<!-- palouse:start /);
  await most.getByLabel("Your AGENTS.md").setInputFiles({
    name: "AGENTS.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("<!-- palouse:end -->"),
  });
  await expect(most.getByRole("alert")).toContainText("can't tell which part of this file is its own");
  await page.goto(appPage);

  // The list of what it's built from, with the file that couldn't be read.
  const packages = page.getByRole("region", { name: "Packages" });
  await expect(packages.getByText("2 packages, 1 only for development.")).toBeVisible();
  await packages.getByText("Not complete: 1 file").click();
  await expect(packages.getByText("old/bun.lockb couldn't be read.")).toBeVisible();
  const saving = page.waitForEvent("download");
  await packages.getByRole("button", { name: "Download as CycloneDX" }).click();
  expect((await saving).suggestedFilename()).toMatch(/^palouse-.+-packages-.+\.cdx\.json$/);
  await check(page);
  const here = page.url();
  await page.goto("/findings");
  await page.getByRole("link", { name: "Search packages" }).click();
  await page.getByLabel("Package", { exact: true }).fill("marked");
  await page.getByLabel("Versions (optional)").fill("newest");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText(/^Write the versions like/)).toBeVisible();
  // The browser logs the refusal itself.
  forgive("400");
  await page.getByLabel("Versions (optional)").fill("<4");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const using = page.getByRole("region", { name: "Apps that use it" });
  await expect(using.getByText("marked 0.3.5").first()).toBeVisible();
  await page.getByText(/not fully checked$/).click();
  await check(page);
  await shot("packages");
  await page.goto(here);

  const canRead = await allowCopying(page.context());
  await page.getByRole("button", { name: "Copy fix prompt" }).click();
  await expect(page.getByText(/^Copied \d+ findings/)).toBeVisible();
  if (canRead) {
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    writeFileSync(`test-results/${info.project.name}-fix-prompt.txt`, copied);
    expect(copied).toContain("src/Notes.tsx:5");
    expect(copied.indexOf("marked 0.3.5")).toBeGreaterThan(0);
    expect(copied.indexOf("minimist 1.2.0")).toBeGreaterThan(copied.indexOf("marked 0.3.5"));
  }

  await page.getByRole("button", { name: /^Notifications, \d+ unread/ }).click();
  const news = page.getByRole("dialog", { name: "Notifications" });
  await expect(news.getByRole("link", { name: /was scanned/ }).first()).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-news.png` });
  await news
    .getByRole("link", { name: new RegExp(REPO[info.project.name as keyof typeof REPO].name) })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: /^Scan from/, level: 1 })).toBeVisible();
  await expect(news).toBeHidden();
  await page.getByRole("button", { name: "Copy fix prompt" }).click();
  await expect(page.getByText(/^Copied \d+ findings/)).toBeVisible();
  await page.getByRole("link", { name: "See open findings" }).click();
  await expect(page.getByRole("heading", { name: "Open findings" })).toBeInViewport();
  await page.goBack();
  await page.goBack();

  await page.getByRole("link", { name: /src\/Notes.tsx:5/ }).click();
  await expect(page.getByRole("region", { name: "Code" })).toBeVisible();
  await expect(page.getByText("Any carrier who can write a note")).toBeVisible();
  await expect(page.getByText("Clean the HTML with DOMPurify")).toBeVisible();
  await check(page);
  await shot("finding");
  await page.getByRole("link", { name: "Found", exact: true }).click();
  await expect(page.getByText("OSV-Scanner")).toBeVisible();
  await expect(page.getByText("The database rules that are set by hand in Supabase")).toBeVisible();
  await check(page);
  await shot("scan");

  await page.goto("/findings");
  await page.getByRole("searchbox").fill(REPO[info.project.name as keyof typeof REPO].name);
  await expect(page.getByRole("link", { name: /src\/Notes.tsx:5/ })).toBeVisible();
  await check(page);
  await shot("findings");
  await page.getByRole("button", { name: "Fixed" }).click();
  await expect(page.getByText("No findings match that search.")).toBeVisible();
  await page.getByRole("button", { name: "Ruled out" }).click();
  await page.getByRole("link", { name: /HTML added to the page without cleaning/ }).click();
  await expect(page.getByText("React shows this one as text.")).toBeVisible();
  await check(page);
  await shot("ruled-out");
});

test("a reviewer answers what the AI review ruled out, and the release status follows", async ({ page }, info) => {
  const { name } = REPO[info.project.name as keyof typeof REPO];
  const shot = (what: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${what}.png`, fullPage: true });
  const openApp = async () => {
    await page.goto("/");
    await page
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .filter({ visible: true })
      .click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  };
  const setTier = async (tier: string) => {
    await openApp();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByLabel("Risk tier").selectOption(tier);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: "Release status" })).toBeVisible();
  };
  const rules = page.getByRole("list", { name: "Release rules" });
  const waiting = rules.getByText(/The AI review ruled out 1, and a reviewer has to agree$/);

  // A high severity finding only blocks an app that's business critical.
  await setTier("Business-critical");
  await expect(page.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(waiting).toBeVisible();
  await check(page);
  await shot("blocked");

  await page.goto("/findings");
  await page.getByRole("searchbox").fill(name);
  await page.getByRole("button", { name: "Ruled out" }).click();
  await expect(page.getByText("Waiting for a reviewer to agree")).toBeVisible();
  await page.getByRole("link", { name: /HTML added to the page without cleaning/ }).click();
  await expect(page.getByText(/If it would block a release, it still does until a reviewer agrees/)).toBeVisible();
  await check(page);

  await page.getByRole("button", { name: "Keep it open" }).click();
  await expect(page.getByText(/disagreed with the AI review, which said: React shows this one as text/)).toBeVisible();
  await expect(page.getByRole("link", { name: "A reviewer kept it open" })).toBeVisible();
  await check(page);
  await shot("kept-open");

  await page.getByRole("button", { name: "It's not a problem" }).click();
  await expect(page.getByText("Nothing. React shows this one as text.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open it again" })).toBeVisible();
  await check(page);
  await shot("agreed");

  // Nothing waits for a reviewer now. The other findings still block it.
  await openApp();
  await expect(rules.getByText(/Leaked secrets/)).toBeVisible();
  await expect(waiting).toBeHidden();

  await setTier("Team");
});

test("new code on GitHub starts a scan by itself", async ({ page, playwright, baseURL }, info) => {
  const { name } = REPO[info.project.name as keyof typeof REPO];
  await page.goto("/");
  await page
    .getByRole("link", { name: new RegExp(`^${name}`) })
    .filter({ visible: true })
    .click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

  // The message that GitHub sends, signed the way it does. See scripts/e2e.yml for the secret.
  const message = JSON.stringify({
    ref: "refs/heads/main",
    deleted: false,
    installation: { id: 7001 },
    repository: { id: info.project.name === "desktop" ? 101 : 102 },
  });
  const github = await playwright.request.newContext({ baseURL: baseURL ?? "" });
  const sent = await github.post("/api/v1/hooks/github", {
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", "only-for-the-browser-tests").update(message).digest("hex")}`,
    },
    data: message,
  });
  expect(sent.status()).toBe(202);
  await github.dispose();

  const scans = page.getByRole("region", { name: "Scans" });
  await expect(async () => {
    await page.reload();
    await expect(scans.getByRole("link", { name: /new code/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await check(page);
  await scans.getByRole("link", { name: /new code/ }).click();
  await expect(page.getByText("Started by new code on main")).toBeVisible();
  await expect(page.getByText(/new and \d+ fixed\. After this scan/)).toBeVisible({ timeout: 20_000 });
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-push-scan.png`, fullPage: true });
});

test("a pull request is scanned, and the app stays as it is", async ({ page, playwright, baseURL }, info) => {
  const { name } = REPO[info.project.name as keyof typeof REPO];
  await page.goto("/");
  await page
    .getByRole("link", { name: new RegExp(`^${name}`) })
    .filter({ visible: true })
    .click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  const message = JSON.stringify({
    action: "opened",
    number: 7,
    pull_request: { base: { ref: "main" } },
    installation: { id: 7001 },
    repository: { id: info.project.name === "desktop" ? 101 : 102 },
  });
  const github = await playwright.request.newContext({ baseURL: baseURL ?? "" });
  const sent = await github.post("/api/v1/hooks/github", {
    headers: {
      "content-type": "application/json",
      "x-github-event": "pull_request",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", "only-for-the-browser-tests").update(message).digest("hex")}`,
    },
    data: message,
  });
  expect(sent.status()).toBe(202);
  await github.dispose();

  const pulls = page.getByRole("region", { name: "Pull requests" });
  await expect(async () => {
    await page.reload();
    await expect(pulls.getByRole("link", { name: /Pull request #7.*Finished/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await check(page);
  // The same result is on GitHub by now, which here is a stand-in.
  await expect(page.getByRole("region", { name: "Check on GitHub" })).toContainText("GitHub shows the result");
  await page.screenshot({ path: `test-results/shots/${info.project.name}-github-check.png`, fullPage: true });
  await pulls.getByRole("link", { name: /Pull request #7/ }).click();
  await expect(page.getByRole("heading", { name: "Pull request #7", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Release rules" })).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-pull-request.png`, fullPage: true });
});

test("a release is asked for, and approved on this screen size", async ({ page, playwright, baseURL }, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const { name } = REPO[size as keyof typeof REPO];
  const shot = (what: string) => page.screenshot({ path: `test-results/shots/${size}-${what}.png`, fullPage: true });
  const openApp = async () => {
    await page.goto("/");
    await page
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .filter({ visible: true })
      .click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  };
  const setTier = async (tier: string) => {
    await openApp();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByLabel("Risk tier").selectOption(tier);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: "Release status" })).toBeVisible();
  };
  await setTier("Business-critical");
  const message = JSON.stringify({
    action: "opened",
    number: 8,
    pull_request: { base: { ref: "main" } },
    installation: { id: 7001 },
    repository: { id: size === "desktop" ? 101 : 102 },
  });
  const github = await playwright.request.newContext({ baseURL: baseURL ?? "" });
  await github.post("/api/v1/hooks/github", {
    headers: {
      "content-type": "application/json",
      "x-github-event": "pull_request",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", "only-for-the-browser-tests").update(message).digest("hex")}`,
    },
    data: message,
  });
  await github.dispose();
  const pulls = page.getByRole("region", { name: "Pull requests" });
  await expect(async () => {
    await page.reload();
    await expect(pulls.getByRole("link", { name: /Pull request #8.*Finished/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await pulls.getByRole("link", { name: /Pull request #8/ }).click();
  await page.getByRole("button", { name: "Ask for approval" }).click();
  await page.getByLabel("Note for the reviewer").fill("Adds partial payments");
  await check(page);
  await shot("ask-approval");
  await page.getByRole("button", { name: "Send request" }).click();
  await page.getByRole("link", { name: "See the approval request" }).click();
  await expect(page.getByText("“Adds partial payments”")).toBeVisible();
  // This admin asked, so they can't approve it until they let people approve their own. Both screen sizes share the
  // organization, so the other one may have allowed it already.
  const refused = page.getByText("You asked for this, so someone else has to decide.");
  const approve = page.getByRole("button", { name: /^Approve/ });
  await expect(refused.or(approve)).toHaveCount(1);
  await check(page);
  await shot("approval-yours");
  const request = page.url();

  await page.goto("/organization");
  const own = page.locator("#approvals");
  await expect(own.getByRole("button")).toBeVisible();
  if (await own.getByRole("button", { name: "Allow it" }).isVisible()) {
    await own.getByRole("button", { name: "Allow it" }).click();
  }
  await expect(own.getByText("It's allowed.")).toBeVisible();
  await check(page);

  await page.goto("/approvals");
  await expect(page.getByRole("list", { name: "Waiting for you" }).getByRole("link", { name })).toBeVisible();
  await check(page);
  await shot("approvals");
  await page.goto(request);
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText("Say why, so they know what to change")).toBeVisible();
  await page.getByLabel("Note").fill("Totals add up");
  await check(page);
  await shot("approval-decide");
  await page.getByRole("button", { name: /^Approve commit/ }).click();
  await expect(page.getByText(/This code can be released until/)).toBeVisible();
  await expect(page.getByText("approved it, and had asked for it too")).toBeVisible();
  await check(page);
  await shot("approved");
  await page.getByRole("link", { name: "See the scan" }).click();
  await expect(page.getByText("A person approved this version of the pull request.")).toBeVisible();
  await check(page);
  await setTier("Team");

  // A finding in the same app: asked about, accepted for a while, and opened again.
  const first = page.locator('a[href*="/findings/"]').filter({ visible: true }).first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(page.getByRole("heading", { name: "Can't fix it now?" })).toBeVisible();
  await check(page);
  await page.getByRole("button", { name: "Ask to accept it for now" }).click();
  await page.getByLabel("Reason").fill("Only staff can reach it");
  await page.getByLabel("For how long").selectOption("30 days");
  await check(page);
  await shot("ask-waiver");
  await page.getByRole("button", { name: "Ask a reviewer" }).click();
  await expect(page.getByRole("heading", { name: "Asked to accept this for 30 days" })).toBeVisible();
  await check(page);
  await shot("waiver-decide");
  const finding = page.url();
  await page.goto("/approvals");
  await expect(
    page.getByRole("list", { name: "Findings waiting for you" }).getByRole("link").filter({ hasText: name }),
  ).toBeVisible();
  await check(page);
  await shot("approvals-findings");
  await page.goto(finding);
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText("Say why, so they know what to do")).toBeVisible();
  await page.getByRole("button", { name: "Accept for 30 days" }).click();
  await expect(page.getByRole("heading", { name: /^Accepted until/ })).toBeVisible();
  await expect(page.getByText("Accepted for now", { exact: true })).toBeVisible();
  await check(page);
  await shot("waived");
  await page.goto("/findings");
  await page.getByRole("button", { name: "Accepted for now" }).click();
  await expect(
    page.getByRole("region", { name: "Accepted for now findings" }).getByRole("link").filter({ hasText: name }),
  ).toHaveCount(1);
  await check(page);
  await page.goto(finding);
  await page.getByRole("button", { name: "Open it again" }).click();
  await expect(page.getByRole("heading", { name: "Earlier requests" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Can't fix it now?" })).toBeVisible();
  await check(page);
});

test("a system needs approval before an app may use it", async ({ page }, info) => {
  test.setTimeout(90_000);
  const size = info.project.name;
  const { name, system } = REPO[size as keyof typeof REPO];
  const shot = (what: string) => page.screenshot({ path: `test-results/shots/${size}-${what}.png`, fullPage: true });
  const openApp = async () => {
    await page.goto("/");
    await page
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .filter({ visible: true })
      .click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  };
  await page.goto("/systems");
  await page.getByRole("button", { name: `Require approval for ${system}` }).click();
  await expect(page.getByText("1 app uses it.")).toBeVisible();
  await page.getByLabel("What to say when asking").fill("Say which records the app reads");
  await check(page);
  await shot("system-switch");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: `Change approval for ${system}` })).toBeVisible();
  await check(page);

  await openApp();
  await expect(page.getByText("The release rules block this app", { exact: false })).toBeVisible();
  await expect(page.getByText("It needs approval, and nobody has said yet why the app uses it.")).toBeVisible();
  await check(page);
  await shot("app-needs-approval");
  await page.getByRole("link", { name: `Ask for approval: ${system}` }).click();
  await expect(page.getByRole("heading", { name: `${system} in ${name}`, level: 1 })).toBeVisible();
  await expect(page.getByText("Say which records the app reads")).toBeVisible();
  await check(page);
  await shot("system-ask");
  await page.getByLabel(`Why does the app need ${system}?`).fill("It matches invoices to orders");
  await page.getByRole("button", { name: "Ask a reviewer" }).click();
  await expect(page.getByText("“It matches invoices to orders”")).toBeVisible();
  const request = page.url();

  // Approving your own requests was allowed in the test before this one.
  await page.goto("/approvals");
  await expect(
    page.getByRole("list", { name: "Systems waiting for you" }).getByRole("link").filter({ hasText: name }),
  ).toBeVisible();
  await check(page);
  await shot("approvals-systems");
  await page.goto(request);
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText("Say why, so they know what to change")).toBeVisible();
  await check(page);
  await shot("system-decide");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(`${name} may use ${system}.`)).toBeVisible();
  await check(page);
  await openApp();
  await expect(page.getByText("Approved for this app.")).toBeVisible();
  await check(page);

  await page.goto(request);
  await page.getByRole("button", { name: "End this approval" }).click();
  await page.getByLabel("Reason").fill("The data moved");
  await check(page);
  await page.getByRole("button", { name: "End it" }).click();
  await expect(page.getByRole("heading", { name: "Ask again" })).toBeVisible();
  await page.getByLabel(`Why does the app need ${system}?`).fill("Only for old orders");
  await page.getByRole("button", { name: "Ask a reviewer" }).click();
  await expect(page.getByRole("heading", { name: "Earlier" })).toBeVisible();
  await check(page);
  await shot("system-again");

  // Off again, because the other tests need the app as it was.
  await page.goto("/systems");
  await page.getByRole("button", { name: `Change approval for ${system}` }).click();
  await check(page);
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByRole("button", { name: `Require approval for ${system}` })).toBeVisible();
});

test("combine a system that was entered twice", async ({ page }, info) => {
  const [right, wrong] = [`Workday ${info.project.name}`, `Workday HR ${info.project.name}`];
  await page.goto("/apps/new/by-hand");
  await page.getByLabel("Name", { exact: true }).fill(`Leave ${info.project.name}`);
  await page.getByLabel("Risk tier").selectOption("Personal");
  for (const [i, name] of [right, wrong].entries()) {
    await page.getByRole("button", { name: "Add system" }).click();
    await page.getByLabel(`System ${i + 1}`, { exact: true }).fill(name);
    await page.getByLabel(`How sensitive is the data in ${name}`, { exact: true }).selectOption("Internal");
  }
  await page.getByRole("button", { name: "Add app" }).click();
  await expect(page.getByRole("link", { name: "Link its repo" })).toBeVisible();
  await page.goto("/systems");
  await page.getByRole("button", { name: `Rename ${wrong}` }).click();
  await page.getByLabel("System name").fill(right);
  problems.length = 0;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("already a system");
  await check(page);
  // The browser logs the refusal itself.
  forgive("409");
  await page.getByRole("button", { name: "Combine them" }).click();
  await expect(page.getByRole("heading", { name: wrong })).toBeHidden();
  await expect(page.getByRole("heading", { name: right, exact: true })).toBeVisible();
});

test("register, change and retire an app", async ({ page }, info) => {
  const name = `Invoice Matcher ${info.project.name}`;
  // Its own for each screen size. Another test asks for approval of a system that the other apps use.
  const system = `Ledger ${info.project.name}`;
  await page.goto("/");
  await page.getByRole("link", { name: "Add app" }).first().click();
  await page.getByRole("link", { name: "Add it by hand" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What it does").fill("Matches carrier invoices to loads");
  await page.getByLabel("Owner", { exact: true }).selectOption("Someone new");
  await page.getByLabel("New owner's name").fill("Tomas Reyes");
  await page.getByLabel("Team", { exact: true }).selectOption("New team");
  await page.getByLabel("New team's name").fill(`Finance ${info.project.name}`);
  await page.getByLabel("Built with").selectOption("Power Apps");
  await page.getByLabel("Risk tier").selectOption("Business-critical");
  await page.getByLabel("Web address").fill("https://invoices.example.com");
  await page.getByLabel(/I'm allowed/).check();
  await page.getByRole("button", { name: "Add system" }).click();
  await page.getByLabel("System 1", { exact: true }).fill(system);
  await page.getByLabel(`How sensitive is the data in ${system}`).selectOption("Confidential");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-form.png`, fullPage: true });
  await page.getByRole("button", { name: "Add app" }).click();

  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Needs review")).toBeVisible();
  await expect(page.getByText(/Palouse hasn't seen this app's code/)).toBeVisible();
  await expect(page.locator("nav a[aria-current=page]").filter({ visible: true })).toHaveText("Apps");
  await expect(page.getByRole("link", { name: "invoices.example.com" })).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-detail.png`, fullPage: true });

  // On a wide screen, the search reaches from the first button to the bell.
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search apps" });
  await expect(search).toBeVisible();
  if (info.project.name === "desktop") {
    const edges = async (l: Locator) => {
      const box = await l.boundingBox();
      if (!box) throw new Error("Not on the page");
      return { left: Math.round(box.x), right: Math.round(box.x + box.width), top: box.y, height: box.height };
    };
    const first = await edges(page.getByRole("link", { name: "Ask for a new app" }));
    const bell = await edges(page.getByRole("button", { name: /^Notifications/ }));
    expect(await edges(search)).toMatchObject({ left: first.left, right: bell.right });
    expect({ top: bell.top, height: bell.height }).toEqual({ top: first.top, height: first.height });
  }
  await check(page);
  await page.goBack();

  // Nothing answers there. A check that fails says so, and changes nothing about the app.
  await page.getByRole("button", { name: "Check address" }).click();
  await expect(page.getByText(/couldn't find this address on the public internet/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Needs review")).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-address.png`, fullPage: true });
  await page.getByRole("link", { name: /live address/ }).click();
  await expect(page.getByRole("heading", { name: "What was checked" })).toBeVisible();
  await check(page);
  await page.goBack();

  // There's no code to look at, so a person approves its address and systems. An earlier test let people approve what
  // they asked for.
  const here = page.url();
  await page.getByRole("button", { name: "Ask for approval" }).click();
  await page.getByRole("button", { name: "Send request" }).click();
  await page.getByRole("link", { name: "See the approval request" }).click();
  await expect(page.getByText(`${system}, confidential`)).toBeVisible();
  await expect(page.getByText(/Palouse hasn't seen this app's code/)).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-approve-details.png`, fullPage: true });
  await page.getByRole("button", { name: "Approve this app" }).click();
  await expect(page.getByText(/^This app can be released until/)).toBeVisible();
  await check(page);
  await page.goto(here);
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  await check(page);

  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Risk tier").selectOption("Team");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("dd", { hasText: /^Team$/ })).toBeVisible();
  await expect(page.getByText("Not scanned")).toBeVisible();

  await page.getByRole("link", { name: "Apps" }).filter({ visible: true }).first().click();
  await page.getByRole("searchbox").fill(system.toLowerCase());
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-apps.png` });

  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.getByText("Retired", { exact: true })).toBeVisible();
});

test("ask for a new app, decide on it and add it", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${name}.png`, fullPage: true });
  const name = `Yard Map ${info.project.name}`;
  await page.goto("/");
  await page.getByRole("link", { name: "Ask for a new app" }).click();
  await page.getByLabel("What should we call it?").fill(name);
  await page.getByLabel("What is it for?").fill("Shows which trailer is in which yard slot.");
  await page.getByLabel("Who will use it?").fill("About 40 yard staff");
  await expect(page.getByText("You can start without a request.")).toBeVisible();
  await page.getByRole("button", { name: "Add system" }).click();
  await page.getByLabel("System 1", { exact: true }).fill("Carrier records");
  await page.getByLabel("How sensitive is the data in Carrier records").selectOption("Regulated");
  await expect(page.getByText("It uses regulated data. A reviewer decides.")).toBeVisible();
  await page.getByLabel("Link to a ticket").fill("https://tickets.example.com/browse/YARD-12");
  await check(page);
  await shot("request-form");
  await page.getByRole("button", { name: "Send request" }).click();

  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "This is your own request" })).toBeVisible();
  await expect(page.getByLabel("Risk tier")).toHaveValue("business-critical");
  await check(page);
  await shot("request");

  await page.goto("/");
  await page.getByRole("link", { name: "See requests" }).click();
  await check(page);
  await shot("requests");
  await page.getByRole("link", { name: new RegExp(name) }).click();

  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await page.getByLabel("Why not?").fill("Dock Scheduler covers this.");
  await page.getByRole("button", { name: "Decline request" }).click();
  await expect(page.getByText(/declined this. You can change it/)).toBeVisible();
  await page.getByRole("button", { name: "Change the decision" }).click();
  await page.getByRole("button", { name: "Accept request" }).click();
  await expect(page.getByText(/accepted this as business-critical/)).toBeVisible();
  await expect(page.getByText("Decided on their own request")).toHaveCount(2);
  await check(page);
  await shot("request-accepted");

  await page.getByRole("link", { name: "Add the app" }).click();
  await page.getByRole("link", { name: "Add it by hand" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(page.getByLabel("System 1", { exact: true })).toHaveValue("Carrier records");
  await expect(page.getByLabel("Risk tier")).toHaveValue("business-critical");
  await check(page);
  await page.getByRole("button", { name: "Add app" }).click();
  await page.getByRole("link", { name: "See what was asked for" }).click();
  await expect(page.getByText("App added")).toBeVisible();
  await page.goto("/activity");
  await expect(page.getByText("Decided on their own request").first()).toBeVisible();
});

test("invite someone and pass the link on", async ({ page, browser }, info) => {
  const email = `lena-${info.project.name}@example.com`;
  await page.goto("/members");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role", { exact: true }).selectOption("Reviewer");
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = await page.getByLabel("Invitation link").inputValue();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-members.png`, fullPage: true });

  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const other = await theirs.newPage();
  await other.goto(link);
  await other.getByLabel("Your name").fill("Lena Fischer");
  await other.getByLabel("Password", { exact: true }).fill("another long password");
  await other.getByLabel("Confirm password").fill("another long password");
  await check(other);
  await other.getByRole("button", { name: "Create account" }).click();
  await expect(other.getByRole("heading", { name: "Set up two-step sign-in" })).toBeVisible();
  await check(other);
  await other.screenshot({ path: `test-results/shots/${info.project.name}-two-step.png`, fullPage: true });
  // Putting it off works for looking around, with a reminder on every page.
  await other.getByRole("button", { name: "Skip for 7 days" }).click();
  await expect(other.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await check(other);
  await other.screenshot({ path: `test-results/shots/${info.project.name}-skipped.png` });
  await other.getByRole("complementary", { name: "Two-step sign-in" }).getByRole("link", { name: "Set it up" }).click();
  await expect(other.getByRole("button", { name: /^Skip/ })).toBeHidden();
  await check(other);
  await other.getByRole("button", { name: "Continue" }).click();
  const uri = (await other.getByRole("link", { name: "Open your authenticator app" }).getAttribute("href")) ?? "";
  await check(other);
  await other.screenshot({ path: `test-results/shots/${info.project.name}-qr.png`, fullPage: true });
  await other.getByLabel("6-digit code").fill(totp(uri));
  await other.getByRole("button", { name: "Turn on" }).click();
  await other.getByRole("button", { name: "I saved them" }).click();
  await expect(other.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await other.goto("/members");
  await expect(other.getByText(email)).toBeVisible();
  await expect(other.getByText("Invite someone")).toBeHidden();
  await theirs.close();
});

test("change the organization, and read how data is looked after", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/${info.project.name}-${name}.png`, fullPage: true });
  await page.goto("/account");
  await page.getByRole("link", { name: "Organization settings" }).filter({ visible: true }).last().click();
  await expect(page.getByRole("heading", { name: "Ridgeline Freight", level: 1 })).toBeVisible();
  await expect(page.locator("nav a[aria-current=page]").filter({ visible: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  // Both screen sizes share the organization, so each saves a list of its own.
  const images = page.getByLabel("Images", { exact: true });
  await images.fill("node 22");
  await page.getByRole("button", { name: "Save images" }).click();
  await expect(page.getByText(/^Write each image as you would after FROM/)).toBeVisible();
  await images.fill(`node:22-*\nregistry.example.com/${info.project.name}/*`);
  await page.getByRole("button", { name: "Save images" }).click();
  await expect(page.getByText("Scans report every Dockerfile that builds on something else.")).toBeVisible();
  // The browser logs the refusal itself.
  forgive("400");

  await page.getByRole("button", { name: "Delete organization" }).click();
  const remove = page.getByRole("button", { name: "Delete for everyone" });
  await page.getByLabel("Type Ridgeline Freight to confirm").fill("Ridgeline");
  await expect(remove).toBeDisabled();
  await page.getByLabel("Type Ridgeline Freight to confirm").fill("Ridgeline Freight");
  await expect(remove).toBeEnabled();
  await check(page);
  await shot("organization");
  await page.getByRole("button", { name: "Keep it" }).click();

  for (const [link, title] of [
    ["Security and your data", "security"],
    ["AI policy", "ai-policy"],
  ] as const) {
    await page.goto("/organization");
    await page.getByRole("link", { name: new RegExp(`^${link}`) }).click();
    await expect(page.getByRole("heading", { name: link, level: 1 })).toBeVisible();
    await check(page);
    await shot(title);
  }
});

test("move between organizations", async ({ page }, info) => {
  // Stands in for a second organization, because first-run setup makes one.
  const second = {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Ridgeline Labs",
    slug: "labs",
    role: "member",
    requireTwoStep: true,
    aiReview: false,
    modules: [],
    onboarded: true,
  };
  await page.route("**/api/v1/me", async (route) => {
    const res = await route.fetch();
    const me = await res.json();
    await route.fulfill({ response: res, json: { ...me, organizations: [...me.organizations, second] } });
  });
  await page.route("**/api/v1/notifications", (route) =>
    route.fulfill({ json: { notifications: [], unread: 0, waiting: false } }),
  );
  await page.route("**/api/v1/requests", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/approvals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/waivers", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/system-approvals", (route) => route.fulfill({ json: [] }));
  const asked: (string | null)[] = [];
  await page.route("**/api/v1/apps", async (route) => {
    asked.push(await route.request().headerValue("palouse-organization"));
    await route.fulfill({ json: [] });
  });
  await page.goto("/organization");
  const pick = page.getByRole("main").getByLabel("Switch organization");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-switch.png` });
  await pick.selectOption("Ridgeline Labs");
  await expect(page.getByRole("heading", { name: "Add your first app" })).toBeVisible();
  await expect(page).toHaveURL(/\/labs$/);
  expect(asked.at(-1)).toBe(second.id);

  // The address decides, even though the other one was used last.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Ridgeline Freight", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Apps" }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/ridgeline-freight$/);
  await expect.poll(() => asked.at(-1)).not.toBe(second.id);
  await page.goto("/labs");
  await expect.poll(() => asked.at(-1)).toBe(second.id);
});

test("the address says which organization a page is in", async ({ page }, info) => {
  // Links from before addresses had a name in them still work.
  await page.goto("/findings?from=old#top");
  await expect(page).toHaveURL(/\/ridgeline-freight\/findings\?from=old#top$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Findings", level: 1 })).toBeVisible();
  await page.goto("/someone-else/findings");
  await expect(page.getByText("There's no organization at this address, or you aren't in it.")).toBeVisible();
  // The browser logs the refusal itself.
  forgive("no organization at this address");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-wrong-address.png` });
  await page.getByRole("link", { name: "Go to the home page" }).click();
  await expect(page).toHaveURL(/\/ridgeline-freight$/);
});

test("an answer that's cut off halfway says so, instead of showing nothing", async ({ page }) => {
  await page.route("**/api/v1/findings?*", (route) =>
    route.fulfill({ contentType: "application/json", body: '{"findings":[' }),
  );
  await page.goto("/findings");
  await expect(page.getByRole("alert")).toContainText("Can't reach Palouse", { timeout: 20_000 });
  await check(page);
});

test("the menu stays put while the next area loads", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  // Longer than the router waits before it shows that it's loading.
  await page.route("**/api/v1/members", async (route) => {
    await new Promise((r) => setTimeout(r, 1_800));
    await route.continue();
  });
  await page.evaluate(() => {
    const seen = { hidden: 0, frames: 0 };
    Object.assign(window, { seen });
    const nav = [...document.querySelectorAll("nav")].find((n) => n.checkVisibility());
    const look = () => {
      seen.frames++;
      if (!nav?.isConnected || !nav.checkVisibility()) seen.hidden++;
      requestAnimationFrame(look);
    };
    look();
  });
  await menu.getByRole("link", { name: "People" }).click();
  await expect(page.getByText("Loading", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  await menu.getByRole("link", { name: "Findings" }).click();
  await expect(page.getByRole("heading", { name: "Findings", level: 1 })).toBeVisible();
  // Also shows that the page was never loaded again, or this would be gone.
  const seen = await page.evaluate(() => (window as unknown as { seen: { hidden: number; frames: number } }).seen);
  expect(seen.frames).toBeGreaterThan(30);
  expect(seen.hidden).toBe(0);
});

test("the activity log shows the changes and that they're intact", async ({ page }, info) => {
  await page.goto("/activity");
  await expect(page.getByText(/checked, none altered/)).toBeVisible();
  await expect(page.getByText("Risk tier: business-critical to team").first()).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-activity.png` });
});

test("sign out, and get sent to sign in", async ({ browser }, info) => {
  // Its own session, so the shared one stays signed in.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(/sign-in$/);
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-sign-in.png` });
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("the wrong password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("don't match");
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Sign in" }).click();
  // Both screen sizes sign in as the same admin and each code works once, so they use different backup codes.
  const { codes } = JSON.parse(readFileSync("test-results/admin-codes.json", "utf8"));
  await expect(page.getByLabel("6-digit code")).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-code.png` });
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByLabel("Backup code").fill(codes[info.project.name === "phone" ? 0 : 1]);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await page.goto("/account");
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-account.png`, fullPage: true });
  await page.getByLabel("Current password").fill("the wrong password");
  await page.getByLabel("New password").fill("a long test password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in$/);
  await context.close();
});

test("a page left open asks for a code before inviting someone", async ({ page }, info) => {
  await page.goto("/members");
  // Stands in for a session that's more than 15 minutes old.
  let asked = false;
  await page.route("**/api/v1/invitations", async (route) => {
    if (route.request().method() !== "POST" || asked) return route.fallback();
    asked = true;
    await route.fulfill({ status: 403, json: { error: "Enter a code", code: "confirm" } });
  });
  await page.route("**/two-factor/verify-totp", (route) => route.fulfill({ json: { ok: true } }));
  await page.getByLabel("Email").fill(`kim-${info.project.name}@example.com`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dialog).toBeVisible();
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-confirm.png` });
  await dialog.getByLabel("6-digit code").fill("123456");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByLabel("Invitation link")).toBeVisible();
  await expect(dialog).toBeHidden();
  // The browser logs the refusal itself.
  forgive("403");
});

test("send results from your own scanner", async ({ page, playwright, baseURL }, info) => {
  test.setTimeout(60_000);
  const size = info.project.name;
  const { name } = REPO[size as keyof typeof REPO];
  // The second app is a folder of its repo. What a scanner finds outside it is left out.
  const folder = size === "phone" ? "apps/rate-lookup/" : "";
  const shot = (what: string) => page.screenshot({ path: `test-results/shots/${size}-${what}.png`, fullPage: true });
  await page.goto("/account");
  const section = page.getByRole("region", { name: "API tokens" });
  await section.getByLabel("What is it for?").fill(`CodeQL ${size}`);
  await section.getByLabel("What can it do?").selectOption({ label: "Send scan results" });
  await section.getByLabel("Which app?").selectOption({ label: name });
  await check(page);
  await shot("results-token");
  await section.getByRole("button", { name: "Make token" }).click();
  const token = await section.getByLabel(`Token for CodeQL ${size}`).inputValue();
  await expect(section.getByText(`Send scan results for ${name}.`, { exact: false })).toBeVisible();

  const id = await page.evaluate(async (wanted) => {
    const apps: { id: string; name: string }[] = await (await fetch("/api/v1/apps")).json();
    return apps.find((a) => a.name === wanted)?.id;
  }, name);
  const script = await playwright.request.newContext({
    baseURL: baseURL ?? "",
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
    storageState: { cookies: [], origins: [] },
  });
  const send = (commit: string, branch: string) =>
    script.post(`/api/v1/apps/${id}/results?tool=codeql&commit=${commit.repeat(40)}&branch=${branch}`, {
      data: {
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "CodeQL", semanticVersion: "2.27.7" } },
            results: [
              {
                ruleId: "js/code-injection",
                level: "warning",
                message: { text: "This runs text from a request as code" },
                locations: [
                  {
                    physicalLocation: { artifactLocation: { uri: `${folder}src/merge.js` }, region: { startLine: 4 } },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  const sent = await send("a", "refs/heads/main");
  expect(sent.status(), await sent.text()).toBe(201);
  expect((await send("a", "refs/heads/main")).status()).toBe(200);
  await script.dispose();

  await page.goto(`/apps/${id}`);
  const card = page.getByRole("region", { name: "Your own scanners" });
  await expect(card.getByText("1 open finding.", { exact: false })).toBeVisible();
  await check(page);
  await shot("own-scanners");
  await card.getByRole("link", { name: "See the last result from CodeQL" }).click();
  await expect(
    page.getByText("It keeps the rule, the message, the file and the line, and no code.", { exact: false }),
  ).toBeVisible();
  await check(page);
  await shot("own-scanner-result");

  // Put away, because the other tests need the app as it was.
  await page.goto(`/apps/${id}`);
  await card.getByRole("button", { name: "Stop using CodeQL" }).click();
  await check(page);
  await shot("own-scanner-stop");
  await card.getByRole("button", { name: "Yes, stop using it" }).click();
  await expect(card).toBeHidden();
  await check(page);
  await page.goto("/account");
  await section.getByRole("button", { name: `Remove the token CodeQL ${size}` }).click();
  await section.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(section.getByText(`CodeQL ${size}`)).toBeHidden();
});

test("make an API token and use it", async ({ page, playwright, baseURL }, info) => {
  const name = `Script on ${info.project.name}`;
  await page.goto("/account");
  const section = page.getByRole("region", { name: "API tokens" });
  await section.getByLabel("What is it for?").fill(name);
  await check(page);
  await section.getByRole("button", { name: "Make token" }).click();
  // Asks for a code when the sign-in is more than 15 minutes old, which it isn't here.
  const token = await section.getByLabel(`Token for ${name}`).inputValue();
  expect(token).toMatch(/^palouse_/);
  await check(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-token.png`, fullPage: true });
  await section.getByRole("button", { name: "I saved it" }).click();
  await expect(section.getByText(token)).toBeHidden();

  const script = await playwright.request.newContext({
    baseURL: baseURL ?? "",
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
    storageState: { cookies: [], origins: [] },
  });
  expect((await script.get("/api/v1/apps")).status()).toBe(200);
  expect((await script.post("/api/v1/teams", { data: { name: "x" } })).status()).toBe(403);

  await page.goto("/organization");
  const all = page.getByRole("region", { name: "API tokens" });
  await expect(all.getByText(name)).toBeVisible();
  await check(page);
  await all.getByRole("button", { name: `Remove the token ${name}` }).click();
  await all.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(all.getByText(name)).toBeHidden();
  expect((await script.get("/api/v1/apps")).status()).toBe(401);
  await script.dispose();
});
