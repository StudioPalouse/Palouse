import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

/**
 * A stand-in for the parts of GitHub that Palouse calls. The unit tests use it
 * in process, and the browser tests run it as a container (see scripts/e2e.yml).
 */
/** A .tar.gz like GitHub's: everything inside one folder named after the commit. */
export function tarball(files: Record<string, string>, top = "repo-c0ffee") {
  const blocks = Object.entries(files).flatMap(([path, text]) => {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(`${top}/${path}`, 0);
    header.write("0000644\0", 100);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("        0", 148);
    header.write("ustar\u000000", 257);
    header.write(
      `${header
        .reduce((sum, b) => sum + b, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
      148,
    );
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export type Check = {
  id: number;
  name: string;
  head_sha: string;
  external_id: string;
  details_url: string;
  status: string;
  conclusion?: string;
  output: { title: string; summary: string };
};
type Repo = {
  id: number;
  description?: string;
  homepage?: string;
  private?: boolean;
  files: Record<string, string>;
  symlinks?: string[];
  /** The newest commit on main. */
  head?: string;
  /** Pull requests into main, by number. GitHub serves their code from here, also when it comes from a fork. */
  pulls?: Record<number, { head: string; files: Record<string, string> }>;
  /** What protects its branch. */
  rules?: { type: string; parameters?: object }[];
  /** The checks that Palouse put on commits, newest last. */
  checks?: Check[];
  commits?: { name: string; email: string; login?: string; message?: string }[];
};
const tomas = { name: "Tomas Reyes", email: "tomas@ridgeline.example", login: "treyes" };
const lovable = { name: "lovable-dev[bot]", email: "1+lovable-dev[bot]@users.noreply.github.com" };

export const repos: Record<string, Repo> = {
  "ridgeline/invoice-matcher": {
    id: 101,
    private: true,
    description: "Matches carrier invoices to loads",
    homepage: "https://invoices.ridgeline.example",
    files: {
      "README.md": "# Welcome to your Lovable project\n\nhttps://lovable.dev/projects/1\n",
      "package.json": JSON.stringify({
        name: "vite_react_shadcn_ts",
        dependencies: { "@supabase/supabase-js": "^2", stripe: "^17", react: "^19" },
        devDependencies: { "lovable-tagger": "^1" },
      }),
      ".env": "NETSUITE_TOKEN=do-not-read-this",
      ".env.example": "VITE_SUPABASE_URL=\nNETSUITE_ACCOUNT_ID=paste-secret-value-here\n",
      "supabase/config.toml": 'project_id = "x"',
    },
    symlinks: ["CNAME"],
    pulls: {
      7: { head: "feed07", files: { "src/new.ts": "export const x = 1;\n" } },
      8: { head: "feed08", files: { "src/more.ts": "export const y = 2;\n" } },
    },
    commits: [lovable, tomas, tomas, { name: "Ana Diaz", email: "ana@ridgeline.example" }],
  },
  "ridgeline/tools": {
    id: 102,
    private: true,
    files: {
      "apps/rate-lookup/pyproject.toml":
        '[project]\nname = "rate-lookup"\ndependencies = [\n  "fastapi>=0.1",\n  "snowflake-connector-python",\n]\n',
      "apps/rate-lookup/README.md":
        "# Rate lookup\n\nLooks up **contract rates** for a lane before dispatch books a carrier.\n",
      "apps/other/package.json": '{"dependencies":{"twilio":"5"}}',
    },
    pulls: {
      7: { head: "feed07", files: { "apps/rate-lookup/new.py": "x = 1\n" } },
      8: { head: "feed08", files: { "apps/rate-lookup/more.py": "y = 2\n" } },
    },
    commits: [{ ...tomas, message: "Add lookup\n\nCo-Authored-By: Claude <noreply@anthropic.com>" }],
  },
  "acme/public-app": { id: 201, files: { "requirements.txt": "openai==1\n# stripe\n" }, commits: [tomas] },
  "acme/secret-app": { id: 202, private: true, description: "Acme only", files: { "README.md": "x" } },
};
/** Installation id to account. Acme's belongs to somebody else. */
const installations: Record<string, { login: string; type: string; id: number }> = {
  "7001": { login: "ridgeline", type: "Organization", id: 1 },
  "7002": { login: "acme", type: "Organization", id: 2 },
  // Only for github-hook.test.ts. Test files share a database, and a message reaches everyone who connected the account.
  "7101": { login: "ridgeline", type: "Organization", id: 1 },
  "7102": { login: "acme", type: "Organization", id: 2 },
};
/** Sign-in codes, and the role each person has in the account that installed Palouse. */
const people: Record<string, { sees: string[]; admin: string[] }> = {
  "admin-code": { sees: ["7001", "7002"], admin: ["ridgeline"] },
  "member-code": { sees: ["7001"], admin: [] },
};

/** Installations whose owner hasn't approved the permissions that Palouse asked for later. */
export const unapproved = new Set<string>();
let checkIds = 9000;

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const defaultKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export async function startFakeGitHub(options: { port?: number; privateKey?: string; host?: string } = {}) {
  const key = options.privateKey ?? defaultKey;
  const publicKey = createPublicKey(key);
  const requests: { method: string; url: string; authorization: string | undefined }[] = [];
  let limited = false;
  const removed = new Set<string>();

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://fake");
    const authorization = req.headers.authorization;
    requests.push({ method: req.method ?? "", url: req.url ?? "", authorization });
    const token = authorization?.replace("Bearer ", "");
    const send = (status: number, body: unknown, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const missing = () => send(404, { message: "Not Found" });
    const path = decodeURIComponent(url.pathname);
    if (limited) return send(403, {}, { "x-ratelimit-remaining": "0" });

    // The pages a person would see, which here send them straight back.
    if (path.endsWith("/installations/new") || path === "/login/oauth/authorize") {
      const query = new URLSearchParams({ state: url.searchParams.get("state") ?? "", code: "admin-code" });
      if (path.endsWith("/new")) query.set("installation_id", "7001");
      const back = process.env.PALOUSE_BASE_URL ?? "http://localhost:3100";
      res.writeHead(302, { location: `${back}/api/v1/connections/github/callback?${query}` });
      return res.end();
    }
    if (path === "/login/oauth/access_token") {
      let text = "";
      for await (const chunk of req) text += chunk;
      const { code, client_secret } = JSON.parse(text);
      return send(200, people[code] && client_secret === "fake-secret" ? { access_token: code } : { error: "bad" });
    }
    const installed = path.match(/^\/app\/installations\/(\d+)$/)?.[1];
    if (installed) {
      if (!token?.includes(".")) return send(401, {});
      if (!installations[installed] || removed.has(installed)) return missing();
      const later = unapproved.has(installed) ? {} : { checks: "write", pull_requests: "read" };
      return send(200, { id: Number(installed), permissions: { contents: "read", metadata: "read", ...later } });
    }
    const minted = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/)?.[1];
    if (minted) {
      const [head = "", payload = "", signature = ""] = (token ?? "").split(".");
      const good = createVerify("RSA-SHA256").update(`${head}.${payload}`).verify(publicKey, signature, "base64url");
      if (!good) return send(401, {});
      if (!installations[minted] || removed.has(minted)) return missing();
      let text = "";
      for await (const chunk of req) text += chunk;
      const { permissions } = JSON.parse(text);
      if (permissions.checks && unapproved.has(minted)) return send(422, {});
      // One that can write checks can't read code, and the other way around.
      return send(201, { token: `${permissions.checks ? "checks" : "installation"}-${minted}` });
    }

    const person = people[token ?? ""];
    if (path === "/user") return person ? send(200, { id: 9 }) : send(401, {});
    if (path === "/user/installations") {
      const sees = (person?.sees ?? []).map((id) => ({ id: Number(id), account: installations[id] }));
      return send(200, { total_count: sees.length, installations: sees });
    }
    const org = path.match(/^\/user\/memberships\/orgs\/(.+)$/)?.[1];
    if (org) return send(200, { state: "active", role: person?.admin.includes(org) ? "admin" : "member" });

    const account = installations[token?.replace(/^(installation|checks)-/, "") ?? ""]?.login;
    const view = (name: string, r: Repo) => ({
      id: r.id,
      name: name.split("/")[1],
      full_name: name,
      description: r.description ?? null,
      homepage: r.homepage ?? null,
      private: !!r.private,
      archived: false,
      default_branch: "main",
    });
    if (path === "/installation/repositories") {
      const list = Object.entries(repos).filter(([name]) => name.startsWith(`${account}/`));
      return send(200, { total_count: list.length, repositories: list.map(([name, r]) => view(name, r)) });
    }
    const byId = path.match(/^\/repositories\/(\d+)$/)?.[1];
    if (byId) {
      const [name = "", r] = Object.entries(repos).find(([, r]) => String(r.id) === byId) ?? [];
      return !r || (r.private && account !== name.split("/")[0]) ? missing() : send(200, view(name, r));
    }
    const [, api, owner = "", name = "", rest = ""] = path.match(/^(\/repos)?\/([^/]+)\/([^/]+)\/?(.*)$/) ?? [];
    const fullName = `${owner}/${name}`.toLowerCase();
    const repo = repos[fullName];
    if (!repo || (repo.private && account !== owner.toLowerCase())) return missing();
    if (!api) {
      const file = repo.files[rest.split("/").slice(1).join("/")];
      return file === undefined ? missing() : send(200, file);
    }
    if (!rest) return send(200, view(fullName, repo));
    const check = rest.match(/^check-runs(?:\/(\d+))?$/);
    if (check) {
      if (!token?.startsWith("checks-") || account !== owner.toLowerCase()) return send(403, {});
      let text = "";
      for await (const chunk of req) text += chunk;
      repo.checks ??= [];
      const old = repo.checks.find((c) => String(c.id) === check[1]);
      if (check[1] && !old) return missing();
      const saved = Object.assign(old ?? { id: ++checkIds }, JSON.parse(text)) as Check;
      if (!old) repo.checks.push(saved);
      return send(check[1] ? 200 : 201, { ...saved, app: { id: 77 } });
    }
    if (rest === "commits") {
      return send(
        200,
        (repo.commits ?? []).map((c) => ({
          sha: "c0",
          commit: { message: c.message ?? "Update", author: { name: c.name, email: c.email } },
          author: c.login ? { login: c.login } : null,
        })),
      );
    }
    const head = repo.head ?? "c0ffee";
    if (rest === `tarball/${head}`) {
      res.writeHead(200, { "content-type": "application/x-gzip" });
      return res.end(tarball(repo.files));
    }
    const pull = Object.entries(repo.pulls ?? {}).find(
      ([n, p]) => rest === `commits/refs/pull/${n}/head` || rest === `tarball/${p.head}`,
    )?.[1];
    if (pull && rest.startsWith("commits/")) return send(200, { sha: pull.head, commit: { tree: { sha: "7ree" } } });
    if (pull) {
      res.writeHead(200, { "content-type": "application/x-gzip" });
      return res.end(tarball(pull.files));
    }
    if (rest === "branches/main") return send(200, { protected: false });
    if (rest === "rules/branches/main") return send(200, repo.rules ?? []);
    if (rest === "commits/main") return send(200, { sha: head, commit: { tree: { sha: "7ree" } } });
    if (rest === "git/trees/7ree") {
      return send(200, {
        tree: [
          ...Object.entries(repo.files).map(([p, text]) => ({
            path: p,
            type: "blob",
            mode: "100644",
            size: text.length,
          })),
          ...(repo.symlinks ?? []).map((p) => ({ path: p, type: "blob", mode: "120000", size: 9 })),
        ],
      });
    }
    const file = rest.startsWith("contents/") && repo.files[rest.slice("contents/".length)];
    return typeof file === "string" ? send(200, file) : missing();
  }

  const http = createServer((req, res) => {
    answer(req, res).catch((error) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((ready) => http.listen(options.port ?? 0, options.host ?? "127.0.0.1", ready));
  http.unref();
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    requests,
    limit: (on: boolean) => {
      limited = on;
    },
    /** What happens when someone uninstalls Palouse on GitHub. */
    uninstall: (id: string) => removed.add(id),
    /** And when they install it again, or stop pausing it. */
    reinstall: (id: string) => removed.delete(id),
    config: {
      app: { slug: "palouse-fake", clientId: "fake-client", clientSecret: "fake-secret", privateKey: key },
      apiUrl: url,
      rawUrl: url,
      webUrl: url,
    },
  };
}

if (import.meta.main) {
  const key = Buffer.from(process.env.GITHUB_APP_PRIVATE_KEY ?? "", "base64").toString("utf8");
  await startFakeGitHub({ port: 8090, host: "0.0.0.0", privateKey: key }).then(() => setInterval(() => {}, 60_000));
}
