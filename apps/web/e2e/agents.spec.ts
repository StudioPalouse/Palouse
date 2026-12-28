import { createHash, randomBytes } from "node:crypto";
import { check, expect, test } from "./check.ts";
import { newcomer } from "./newcomer.ts";

const REDIRECT = "http://127.0.0.1:33418/callback";

/** An assistant on someone's computer, connecting the way the real ones do. */
async function assistant(base: string, name: string) {
  const post = async (path: string, body: BodyInit, type: string, bearer = {}) => {
    const headers = { "content-type": type, accept: "application/json, text/event-stream", ...bearer };
    const res = await fetch(`${base}${path}`, { method: "POST", headers, body });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? (text || "null")) };
  };
  const about = { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" };
  const { body } = await post("/api/auth/oauth2/register", JSON.stringify(about), "application/json");
  const verifier = randomBytes(32).toString("base64url");
  const asked = new URLSearchParams({
    response_type: "code",
    client_id: body.client_id,
    redirect_uri: REDIRECT,
    scope: "palouse:read palouse:write offline_access",
    state: "s1",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${base}/mcp`,
  });
  let token = "";
  return {
    address: `${base}/api/auth/oauth2/authorize?${asked}`,
    async finish(back: URL) {
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: REDIRECT,
        client_id: body.client_id,
        code_verifier: verifier,
        resource: `${base}/mcp`,
      });
      const got = await post("/api/auth/oauth2/token", form.toString(), "application/x-www-form-urlencoded");
      token = got.body.access_token;
    },
    call: (tool: string, args: object) =>
      post(
        "/mcp",
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
        "application/json",
        { authorization: `Bearer ${token}` },
      ),
  };
}

test("connect an assistant, ask it who owns a system, and disconnect it", async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000);
  const size = info.project.name;
  const { page, context, errors, shot, code } = await newcomer(browser, size, "agents", [/^Systems/]);
  const base = new URL(baseURL ?? "").origin;
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await page.goto("/systems/new");
  await page.getByLabel("Name", { exact: true }).fill("NetSuite");
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("heading", { name: "NetSuite", level: 1 })).toBeVisible();

  await page.goto("/account");
  await expect(page.getByLabel("Address for agents")).toHaveValue(`${base}/mcp`);
  await check(page);

  // Nothing listens where a real assistant would wait for the person to come back.
  await context.route(`${REDIRECT}**`, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Back</h1>" }));
  const cameBack = async () => {
    await page.waitForURL(`${REDIRECT}**`);
    return new URL(page.url());
  };

  const agent = await assistant(base, "Ridgeline helper");
  await page.goto(agent.address);
  await expect(page.getByRole("heading", { name: "Connect Ridgeline helper?" })).toBeVisible();
  await expect(page.getByLabel(/^Let it ask for AI tools/)).not.toBeChecked();
  await check(page);
  await shot("agent-consent");
  await page.getByRole("button", { name: "Don't connect" }).click();
  expect((await cameBack()).searchParams.get("error")).toBe("access_denied");

  // Signed out, so signing in comes first, and then the same question.
  await context.clearCookies();
  await page.goto(agent.address);
  await expect(page.getByText("An agent wants to connect to Palouse.")).toBeVisible();
  await check(page);
  await shot("agent-sign-in");
  await page.getByLabel("Email").fill(`cleo@${size}-agents.example`);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("6-digit code").fill(code());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await agent.finish(await cameBack());

  const answer = await agent.call("find_owner", { system: "netsuite" });
  expect(answer.status).toBe(200);
  expect(JSON.parse(answer.body.result.content[0].text).result.system.name).toBe("NetSuite");

  await page.goto(`${base}/organization`);
  await expect(page.getByRole("list", { name: "Everyone's agents" })).toContainText("Ridgeline helper");
  await check(page);
  await page.goto(`${base}/account`);
  const mine = page.getByRole("list", { name: "Your agents" });
  await expect(mine).toContainText("Can read. Connected");
  await mine.getByRole("button", { name: "Disconnect Ridgeline helper" }).click();
  await check(page);
  await shot("agent-connected");
  await mine.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(mine).toBeHidden();
  expect((await agent.call("find_owner", { system: "netsuite" })).status).toBe(401);

  await page.goto(`${base}/oauth/problem?error=x`);
  await expect(page.getByRole("heading", { name: "That didn't work" })).toBeVisible();
  await check(page);

  expect(errors.filter((e) => !/status of 401/.test(e))).toEqual([]);
  await context.close();
});
