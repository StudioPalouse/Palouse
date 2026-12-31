/**
 * Creates the GitHub App that lets Palouse read the repositories you choose.
 * GitHub shows you what it will be able to do before anything is created.
 *
 *   node scripts/github-app.ts                       saves the settings to .env
 *   node scripts/github-app.ts --fly palouse-test    saves them as Fly secrets
 *
 *   --url https://palouse.example.com   where Palouse runs (default: PALOUSE_BASE_URL or http://localhost:3100)
 *   --org my-company                    the GitHub organization that owns the app (default: your own account)
 *   --update                            let an app that exists already tell Palouse what changes on GitHub
 *   --app palouse-example-com           which app to update (default: the one in .env)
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
    update: { type: "boolean", default: false },
    app: { type: "string" },
  },
});
const base = new URL(values.url).origin;
const { protocol, hostname } = new URL(base);
const reachable = protocol === "https:" && hostname.includes(".") && !/^[\d.]+$/.test(hostname);
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const slug = values.app ?? (values.fly ? undefined : /^GITHUB_APP_SLUG=(.+)$/m.exec(existing)?.[1]);
if (values.update && !reachable) {
  console.error("GitHub can only send messages to an https address on the internet. Say which one with --url.");
  process.exit(1);
}
if (values.update && !slug) {
  console.error("Say which GitHub App to update with --app. Its name is in the address of its page on GitHub.");
  process.exit(1);
}
if (!values.update && !values.fly && /^GITHUB_APP_SLUG=./m.test(existing)) {
  console.error("There's already a GitHub App in .env. Remove the GITHUB_APP_ lines first to make a new one.");
  process.exit(1);
}

const state = randomBytes(24).toString("base64url");
const page = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Palouse</title><body style="font:16px system-ui;margin:3rem">${text}`;
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Saves settings to Fly or .env. What they replace in .env goes. */
function save(lines: string[]) {
  const names = lines.map((line) => line.slice(0, line.indexOf("=")));
  const kept = existing
    .split("\n")
    .filter((line) => !names.some((name) => line.startsWith(`${name}=`)))
    .join("\n");
  const toFile = () =>
    writeFileSync(envFile, `${kept.trimEnd()}\n\n${lines.join("\n")}\n`.trimStart(), { mode: 0o600 });
  if (!values.fly) return toFile();
  const saved = spawnSync("fly", ["secrets", "import", "-a", values.fly], {
    input: `${lines.join("\n")}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (saved.status === 0) return;
  // GitHub only shows these once, so don't lose them.
  toFile();
  throw new Error("Fly didn't accept the settings. They're in .env instead");
}

/**
 * GitHub has no way for a script to turn this on for an app that exists, so its owner pastes two values. Only someone
 * with the link can see them, and nothing is saved before they say it's done.
 */
const hookSecret = randomBytes(32).toString("base64url");
const updatePage = () => {
  const owner = values.org ? `organizations/${encodeURIComponent(values.org)}/` : "";
  const settings = `https://github.com/${owner}settings/apps/${encodeURIComponent(slug ?? "")}`;
  const link = (path: string, text: string) =>
    `<a href="${escapeHtml(settings + path)}" target="_blank" rel="noreferrer">${text}</a>`;
  return page(`<h1>Let GitHub tell Palouse what changes</h1><ol style="line-height:2">
    <li>Open ${link("", "the app's settings")}. Under Webhook, tick Active.</li>
    <li>Webhook URL: <code>${escapeHtml(`${base}/api/v1/hooks/github`)}</code></li>
    <li>Secret: <code>${hookSecret}</code></li>
    <li>Choose Save changes.</li>
    <li>Open ${link("/permissions", "its permissions and events")}. Under Subscribe to events, tick Repository, Push, Pull request, Check run and Check suite, and save. The last three only show once Pull requests is set to Read-only and Checks to Read and write under Repository permissions.</li>
    </ol><form method="post" action="/updated?state=${state}">
    <button style="font:inherit;padding:.6rem 1rem">I've done this. Save the secret</button></form>`);
};

const server = createServer(async (req, res) => {
  const { port } = server.address() as AddressInfo;
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const reply = (status: number, html: string) =>
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(html);
  if (values.update) {
    if (url.searchParams.get("state") !== state) return reply(404, page("Not found"));
    if (url.pathname === "/") return reply(200, updatePage());
    if (url.pathname !== "/updated" || req.method !== "POST") return reply(404, page("Not found"));
    try {
      save([`GITHUB_APP_WEBHOOK_SECRET=${hookSecret}`]);
      reply(200, page("<p>Done. You can close this tab.</p>"));
      console.log(`Saved the secret to ${values.fly ? `the Fly app ${values.fly}` : ".env"}.`);
      if (!values.fly) console.log("Run docker compose up -d for it to take effect.");
    } catch (error) {
      reply(500, page("<p>That didn't work. Look at the terminal.</p>"));
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
    server.close();
    server.closeAllConnections();
    return;
  }
  if (url.pathname === "/") {
    const manifest = {
      name: `Palouse ${new URL(base).hostname}`.slice(0, 34),
      url: base,
      description:
        "Reads the repositories you choose, so Palouse can check the apps in them and show the results on commits.",
      redirect_url: `http://localhost:${port}/created`,
      callback_urls: [`${base}/api/v1/connections/github/callback`],
      request_oauth_on_install: true,
      public: values.public,
      // GitHub only sends messages to an address it can reach. Those about the installation always come.
      ...(reachable
        ? {
            hook_attributes: { url: `${base}/api/v1/hooks/github`, active: true },
            default_events: ["repository", "push", "pull_request", "check_run", "check_suite"],
          }
        : {}),
      // Members is only used to check that whoever connects an organization is one of its owners.
      default_permissions: {
        contents: "read",
        metadata: "read",
        members: "read",
        pull_requests: "read",
        checks: "write",
      },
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
    const app = (await made.json()) as {
      slug: string;
      client_id: string;
      client_secret: string;
      pem: string;
      webhook_secret: string | null;
    };
    const lines = [
      `GITHUB_APP_SLUG=${app.slug}`,
      `GITHUB_APP_CLIENT_ID=${app.client_id}`,
      `GITHUB_APP_CLIENT_SECRET=${app.client_secret}`,
      `GITHUB_APP_PRIVATE_KEY=${Buffer.from(app.pem).toString("base64")}`,
      ...(reachable && app.webhook_secret ? [`GITHUB_APP_WEBHOOK_SECRET=${app.webhook_secret}`] : []),
    ];
    save(lines);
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
  const address = `http://localhost:${(server.address() as AddressInfo).port}`;
  const link = values.update ? `${address}/?state=${state}` : address;
  console.log(`Open ${link} to ${values.update ? "update" : "create"} the GitHub App.`);
  execFile(process.platform === "darwin" ? "open" : "xdg-open", [link], () => {});
});
