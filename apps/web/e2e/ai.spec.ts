import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

test("a high-risk request for an AI tool goes through every stage and is listed with its conditions", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const size = info.project.name;
  const modules = [/^Systems/, /^Vendors/, /^AI governance/];
  const { page, context, errors, shot, menu, open, phone } = await newcomer(browser, size, "council", modules);
  const heading = (name: string, level = 1) => page.getByRole("heading", { name, level, exact: true });
  await expect(heading("Overview")).toBeVisible();
  await page.goto("/teams/new");
  await page.getByLabel("Name", { exact: true }).fill("Dispatch");
  await page.getByRole("button", { name: "Add team" }).click();
  await expect(heading("Dispatch")).toBeVisible();

  // Someone who isn't an admin joins.
  await page.goto("/members");
  await page.getByLabel("Email").fill(`mia@${size}-council.example`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = await page.getByLabel("Invitation link").inputValue();
  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const mia = await theirs.newPage();
  mia.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  mia.on("pageerror", (e) => errors.push(e.message));
  const miasShot = (name: string) => mia.screenshot({ path: `test-results/shots/${size}-${name}.png`, fullPage: true });
  await mia.goto(link);
  await mia.getByLabel("Your name").fill("Mia Tran");
  await mia.getByLabel("Password", { exact: true }).fill("a long test password");
  await mia.getByLabel("Confirm password").fill("a long test password");
  await mia.getByRole("button", { name: "Create account" }).click();
  await mia.getByRole("button", { name: "Skip for 7 days" }).click();
  await expect(mia.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

  // The admin sets up two stages, the second only for high risk.
  await page.goto("/organization");
  await page.getByRole("link", { name: "AI council" }).click();
  await expect(heading("AI council")).toBeVisible();
  await expect(page.getByText("There are no stages yet")).toBeVisible();
  await check(page);
  const addStage = async (name: string, which: string, people: string[]) => {
    await page.getByRole("button", { name: "Add stage" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Decides on").selectOption(which);
    for (const person of people) {
      await page.getByLabel("People", { exact: true }).selectOption(person);
      await expect(page.getByRole("button", { name: `Remove ${person}` })).toBeVisible();
    }
    await check(page);
    await shot(`council-${name.toLowerCase()}`);
    await page.getByRole("button", { name: "Add stage" }).click();
    await expect(heading(name, 2)).toBeVisible();
  };
  await addStage("Leadership", "High risk only", ["Cleo Marsh"]);
  await addStage("Security", "Every request", ["Cleo Marsh", "Mia Tran"]);
  await page.getByRole("button", { name: "Move Security up" }).click();
  await expect(page.getByRole("button", { name: "Move Security up" })).toBeHidden();
  await check(page);
  await shot("council");

  // Mia asks for a tool.
  await mia.reload();
  await mia
    .getByRole("navigation", { name: "Main" })
    .filter({ visible: true })
    .getByRole("link", { name: "Requests" })
    .click();
  await expect(mia.getByText("Nobody has asked for anything yet.")).toBeVisible();
  await check(mia);
  await mia.getByRole("link", { name: "Ask for an AI tool" }).click();
  await mia.getByLabel("What's the tool called?").fill("Lane Screener");
  await mia.getByRole("combobox", { name: "Vendor", exact: true }).fill("Lanewise");
  await mia.getByLabel("What do you want to use it for?").fill("Rank carriers for a load");
  await mia.getByLabel("Why do you need it?").fill("Dispatch spends two hours a day on it.");
  await mia.getByLabel("Which team is it for?").selectOption("Dispatch");
  await mia.getByLabel("How many people will use it?").fill("40");
  await expect(mia.getByText("Low risk")).toBeVisible();
  await mia.getByLabel(/^Will it help decide things about people/).check();
  await expect(mia.getByText("High risk")).toBeVisible();
  await check(mia);
  await miasShot("ai-request-form");
  await mia.getByRole("button", { name: "Send request" }).click();
  await expect(mia.getByRole("heading", { name: "Lane Screener", level: 1 })).toBeVisible();
  await expect(mia.getByText("It's in Security now.")).toBeVisible();
  // She's in this stage, and can't decide on her own request.
  await expect(mia.getByRole("heading", { name: /^Your decision/ })).toBeHidden();
  await expect(mia.getByRole("list", { name: "Stages" }).getByRole("listitem")).toHaveCount(2);
  await check(mia);
  await miasShot("ai-request-sent");

  // The admin is told, and approves the first stage with a condition.
  await page.goto("/");
  await expect(heading("Waiting for you (1)", 2)).toBeVisible();
  await expect(menu.getByRole("link", { name: "Requests 1 waiting for you" })).toBeVisible();
  await check(page);
  await shot("overview-council");
  await menu.getByRole("link", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: "Waiting for you" }).click();
  await check(page);
  await shot("requests-all");
  await page.getByRole("link", { name: /^Lane Screener/ }).click();
  await expect(heading("Your decision for Security", 2)).toBeVisible();
  await page.getByLabel("Conditions").fill("A person makes the final choice.");
  await check(page);
  await shot("ai-request-decide");
  await page.getByRole("button", { name: "Approve request" }).click();
  await expect(heading("Your decision for Leadership", 2)).toBeVisible();

  // The second stage wants a change first.
  await page.getByRole("button", { name: "Ask for changes" }).click();
  await page.getByLabel("What needs to change?").fill("Say what data it sees.");
  await check(page);
  await page.getByRole("button", { name: "Send it back" }).click();
  await expect(page.getByText("It's waiting for Mia Tran.")).toBeVisible();

  await mia.reload();
  await expect(mia.getByText("Say what data it sees.").first()).toBeVisible();
  await mia.getByLabel("Add a comment").fill("On it.");
  await mia.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(mia.getByText("“On it.”")).toBeVisible();
  await check(mia);
  await miasShot("ai-request-changes");
  await mia.getByRole("link", { name: "Change and send again" }).click();
  await expect(mia.getByLabel(/^Will it help decide things about people/)).toBeChecked();
  await mia.getByLabel("What data will it see?").fill("Carrier names and past loads.");
  await check(mia);
  await mia.getByRole("button", { name: "Send request" }).click();
  // The first stage doesn't look again.
  await expect(mia.getByText("It's in Leadership now.")).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await check(page);
  await page
    .getByRole("link", { name: /^Lane Screener needs your decision/ })
    .first()
    .click();
  await expect(heading("Your decision for Leadership", 2)).toBeVisible();
  await page.getByRole("button", { name: "Approve request" }).click();
  await expect(page.getByText("It's approved, with conditions.")).toBeVisible();
  await check(page);
  await shot("ai-request-approved");

  // It's on the list of AI tools, with the condition.
  await open("AI tools");
  await check(page);
  await shot("ai-tools");
  await page.getByRole("link", { name: /^Lane Screener/ }).click();
  await expect(heading("Lane Screener")).toBeVisible();
  await expect(page.getByText("A person makes the final choice.").first()).toBeVisible();
  await expect(page.getByText("Restricted")).toBeVisible();
  await page.getByRole("button", { name: "Record usage" }).click();
  await page.getByLabel("People using it").fill("30");
  await page.getByLabel("Seats you pay for").fill("50");
  await check(page);
  await page.getByRole("button", { name: "Save usage" }).click();
  await expect(page.getByText("60% of the people it's meant for use it.")).toBeVisible();
  await page.getByRole("button", { name: "Set a team's progress" }).click();
  await page.getByLabel("Team", { exact: true }).selectOption("Dispatch");
  await page.getByLabel("Progress").selectOption("Adopted");
  await check(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("list", { name: "Teams" }).getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Add a use" }).click();
  await page.getByLabel("Use", { exact: true }).fill("Set prices");
  await page.getByLabel("Is it allowed?").selectOption("Prohibited");
  await page.getByRole("button", { name: "Add use" }).click();
  await expect(page.getByText("Set prices").first()).toBeVisible();
  await check(page);
  await shot("system-ai");

  // She sees the same, and can't change it.
  await mia.goto("/ai-tools");
  await expect(mia.getByText(/30 using it, 60% of those expected/)).toBeVisible();
  await mia.getByRole("link", { name: /^Lane Screener/ }).click();
  await expect(mia.getByText("Set prices")).toBeVisible();
  await expect(mia.getByRole("heading", { name: "Lane Screener", level: 1 })).toBeVisible();

  // Requests for apps are on the same page.
  await menu.getByRole("link", { name: "Apps", exact: true }).click();
  await expect(heading("Apps")).toBeVisible();
  await expect(page.getByRole("button", { name: "Requests" })).toBeHidden();
  await menu.getByRole("link", { name: /^Requests/ }).click();
  await page.getByRole("link", { name: "Ask for a new app" }).click();
  await page.getByLabel("What should we call it?").fill("Dock board");
  await page.getByLabel("What is it for?").fill("Shows which dock is free.");
  await page.getByLabel("Who will use it?").fill("Yard staff");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(heading("Dock board")).toBeVisible();
  await expect(menu.locator("[aria-current=page]")).toHaveText(/^Requests/);
  await check(page);
  await page.getByRole("link", { name: "Requests", exact: true }).click();
  await expect(page.getByRole("list", { name: "Requests" }).getByRole("listitem")).toHaveCount(2);
  await check(page);
  await shot("requests-both");

  if (phone) {
    await menu.getByRole("link", { name: "More" }).click();
    await check(page);
    await shot("more-council");
  } else {
    await open("Activity");
    await check(page);
    await shot("activity-council");
  }

  // The browser logs the answer from before signing in.
  expect(errors.filter((e) => !e.includes("status of 401"))).toEqual([]);
  await theirs.close();
  await context.close();
});
