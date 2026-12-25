/**
 * Creates the GitHub App that lets Palouse read the repositories you choose.
 * GitHub shows you what it will be able to do before anything is created.
 *
 *   node scripts/github-app.ts                       saves the settings to .env
 *   node scripts/github-app.ts --fly palouse-test    saves them as Fly secrets
 *
 *   --url https://palouse.example.com   where Palouse runs (default: PALOUSE_BASE_URL or http://localhost:3100)
 *   --org my-company                    the GitHub organization that owns the app (default: your own account)
 *   --public                            let other GitHub accounts install it too, for a hosted Palouse
 */
import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: process.env.PALOUSE_BASE_URL || "http://localhost:3100" },
    org: { type: "string" },
    fly: { type: "string" },
    public: { type: "boolean", default: false },
  },
});
const base = new URL(values.url).origin;
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
if (!values.fly && /^GITHUB_APP_SLUG=./m.test(existing)) {
  console.error("There's already a GitHub App in .env. Remove the GITHUB_APP_ lines first to make a new one.");
  process.exit(1);
}

const state = randomBytes(24).toString("base64url");
const page = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Palouse</title><body style="font:16px system-ui;margin:3rem">${text}`;
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const server = createServer(async (req, res) => {
  const { port } = server.address() as AddressInfo;
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const reply = (status: number, html: string) =>
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(html);
  if (url.pathname === "/") {
    const manifest = {
      name: `Palouse ${new URL(base).hostname}`.slice(0, 34),
      url: base,
      description: "Reads the repositories you choose, so Palouse can describe and check the apps in them.",
      redirect_url: `http://localhost:${port}/created`,
      callback_urls: [`${base}/api/v1/connections/github/callback`],
      request_oauth_on_install: true,
      public: values.public,
      // Members is only used to check that whoever connects an organization is one of its owners.
      default_permissions: { contents: "read", metadata: "read", members: "read" },
    };
    const owner = values.org ? `organizations/${encodeURIComponent(values.org)}/` : "";
    return reply(
      200,
      page(`<form method="post" action="https://github.com/${owner}settings/apps/new?state=${state}">
        <input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
        <p>Next, GitHub shows you the app. You can change its name there.</p>
        <button style="font:inherit;padding:.6rem 1rem">Continue to GitHub</button></form>`),
    );
  }
  if (url.pathname !== "/created" || url.searchParams.get("state") !== state) return reply(404, page("Not found"));
  try {
    const code = encodeURIComponent(url.searchParams.get("code") ?? "");
    const made = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "user-agent": "Palouse" },
    });
    if (!made.ok) throw new Error(`GitHub answered ${made.status}`);
    const app = (await made.json()) as { slug: string; client_id: string; client_secret: string; pem: string };
    const lines = [
      `GITHUB_APP_SLUG=${app.slug}`,
      `GITHUB_APP_CLIENT_ID=${app.client_id}`,
      `GITHUB_APP_CLIENT_SECRET=${app.client_secret}`,
      `GITHUB_APP_PRIVATE_KEY=${Buffer.from(app.pem).toString("base64")}`,
    ].join("\n");
    if (values.fly) {
      const saved = spawnSync("fly", ["secrets", "import", "-a", values.fly], {
        input: `${lines}\n`,
        stdio: ["pipe", "inherit", "inherit"],
      });
      if (saved.status !== 0) {
        // GitHub only shows these once, so don't lose them.
        writeFileSync(envFile, `${existing.trimEnd()}\n\n${lines}\n`.trimStart(), { mode: 0o600 });
        throw new Error(`Fly didn't accept the settings. They're in .env instead`);
      }
    } else {
      writeFileSync(envFile, `${existing.trimEnd()}\n\n${lines}\n`.trimStart(), { mode: 0o600 });
    }
    const where = values.fly ? `the Fly app ${values.fly}` : ".env";
    reply(200, page(`<p>Done. You can close this tab.</p>`));
    console.log(`Created ${app.slug} and saved its settings to ${where}.`);
    console.log(
      values.fly
        ? `Open ${base}/apps/new and choose Connect GitHub.`
        : `Run docker compose up -d, open ${base}/apps/new and choose Connect GitHub.`,
    );
  } catch (error) {
    reply(500, page("<p>That didn't work. Look at the terminal.</p>"));
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
  server.close();
  server.closeAllConnections();
});
server.listen(0, "127.0.0.1", () => {
  const link = `http://localhost:${(server.address() as AddressInfo).port}`;
  console.log(`Open ${link} to create the GitHub App.`);
  execFile(process.platform === "darwin" ? "open" : "xdg-open", [link], () => {});
});
