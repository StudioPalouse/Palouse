import { describe, expect, it } from "vitest";
import { detect, filesToRead, mainAuthor, parseRepo, type RepoFacts } from "../src/index.ts";

function facts(files: Record<string, string>, extra: Partial<RepoFacts> = {}): RepoFacts {
  const list = Object.entries(files).map(([path, text]) => ({ path, size: text.length || 1 }));
  const folder = extra.folder ?? "";
  return {
    repoName: "load-board",
    repoDescription: null,
    homepage: null,
    folder,
    files: list,
    contents: new Map(filesToRead(list, folder).map((p) => [p, files[p] ?? ""])),
    commits: [],
    ...extra,
  };
}
const pkg = (dependencies: object, rest = {}) => JSON.stringify({ dependencies, ...rest });
const systems = (f: RepoFacts) => detect(f).systems.map((s) => s.name);

describe("repository links", () => {
  it.each([
    ["https://github.com/acme/app", "acme", "app", ""],
    ["https://github.com/acme/app.git", "acme", "app", ""],
    ["github.com/acme/app/", "acme", "app", ""],
    ["git@github.com:acme/app.git", "acme", "app", ""],
    ["acme/app", "acme", "app", ""],
    ["https://github.com/acme/mono/tree/main/apps/web", "acme", "mono", "apps/web"],
    ["https://github.com/acme/app/issues/4", "acme", "app", ""],
  ])("%s", (link, owner, repo, folder) => expect(parseRepo(link)).toMatchObject({ owner, repo, folder }));

  it.each([
    "",
    "app",
    "https://gitlab.com/acme/app",
    "https://github.com.evil.example/a/b",
    "https://evil.example/github.com/a/b",
    "acme/..",
    "http://169.254.169.254/a/b",
    "acme/%E0%A4%A",
    "a b/c",
  ])("refuses %s", (link) => expect(parseRepo(link)).toBeNull());
});

describe("builder", () => {
  const builder = (f: RepoFacts) => detect(f).builder;
  it.each([
    ["lovable", facts({ "package.json": JSON.stringify({ devDependencies: { "lovable-tagger": "1" } }) })],
    ["replit", facts({ ".replit": "run = 1" })],
    ["v0", facts({ "README.md": "Built with [v0](https://v0.app)" })],
    ["bolt", facts({ ".bolt/config.json": "{}" })],
    ["cursor", facts({ ".cursor/rules/a.mdc": "x" })],
    ["claude-code", facts({ "CLAUDE.md": "x" })],
    ["codex", facts({ ".codex/config.toml": "x" })],
  ])("%s", (tool, f) => {
    expect(builder(f).value).toBe(tool);
    expect(builder(f).evidence.length).toBeGreaterThan(0);
  });
  it("prefers the builder an app started in over the agent used since", () => {
    expect(builder(facts({ "CLAUDE.md": "x", ".replit": "x" })).value).toBe("replit");
  });
  it("reads commit trailers", () => {
    const commits = [{ name: "Jo", email: "j@x.example", login: "jo", message: "Fix\n\nCo-Authored-By: Claude <a@b>" }];
    expect(builder(facts({}, { commits })).value).toBe("claude-code");
  });
  it("needs more than the odd commit", () => {
    const commit = (name: string) => ({ name, email: "a@b", login: null, message: "" });
    const commits = [commit("claude[bot]"), ...Array.from({ length: 50 }, () => commit("Jo"))];
    expect(builder(facts({}, { commits })).value).toBe("unknown");
  });
  it("says unknown when nothing shows it, even with a shared AGENTS.md", () => {
    expect(builder(facts({ "AGENTS.md": "x", "package.json": pkg({ react: "1" }) }))).toEqual({
      value: "unknown",
      evidence: [],
    });
  });
});

describe("systems", () => {
  it("come from packages, setting names and files, with where each was found", () => {
    const f = facts({
      "package.json": pkg({ "@supabase/supabase-js": "2", jsforce: "3" }),
      ".env.example": "NEXT_PUBLIC_NETSUITE_URL=\n# export SLACK_BOT_TOKEN=xoxb-secret\n",
      "supabase/config.toml": "x",
    });
    expect(detect(f).systems).toEqual([
      { name: "NetSuite", evidence: ["NEXT_PUBLIC_NETSUITE_URL in .env.example"] },
      { name: "Salesforce", evidence: ["jsforce in package.json"] },
      { name: "Slack", evidence: ["SLACK_BOT_TOKEN in .env.example"] },
      { name: "Supabase", evidence: ["supabase/config.toml", "@supabase/supabase-js in package.json"] },
    ]);
  });
  it("read Python requirements and both kinds of pyproject", () => {
    expect(systems(facts({ "requirements.txt": "Stripe[async]>=1\n# openai\n-r other.txt\n" }))).toEqual(["Stripe"]);
    const project = '[project]\nname = "openai"\ndependencies = ["snowflake_connector_python>=3", "x"]\n';
    expect(systems(facts({ "pyproject.toml": project }))).toEqual(["Snowflake"]);
    const poetry = '[tool.poetry.dependencies]\npython = "^3"\nboto3 = "^1"\n[tool.other]\nredis = "x"\n';
    expect(systems(facts({ "pyproject.toml": poetry }))).toEqual(["Amazon Web Services"]);
  });
  it("don't match part of a word", () => {
    expect(
      systems(
        facts({ ".env.example": "PRESENTATION_URL=\nDRAWS=\nCENTRAL=\n", "package.json": pkg({ "stripe-like": "1" }) }),
      ),
    ).toEqual([]);
  });
  it("only count the app's own folder", () => {
    const files = { "apps/a/package.json": pkg({ twilio: "1" }), "apps/ab/package.json": pkg({ stripe: "1" }) };
    expect(systems(facts(files, { folder: "apps/a" }))).toEqual(["Twilio"]);
  });
});

describe("name, description and address", () => {
  it("prefer GitHub's own description, then package.json, then the README", () => {
    const files = {
      "package.json": pkg({}, { description: "From package" }),
      "README.md": "# T\n\n[![b](x)](y)\n\nMatches **invoices** to [loads](x) for finance.\n",
    };
    expect(detect(facts(files, { repoDescription: "From GitHub" })).description).toBe("From GitHub");
    expect(detect(facts(files)).description).toBe("From package");
    expect(detect(facts({ "README.md": files["README.md"] })).description).toBe(
      "Matches invoices to loads for finance.",
    );
  });
  it("skip template text", () => {
    expect(
      detect(facts({ "README.md": "# Welcome\n\nThis is a Next.js project bootstrapped with create-next-app.\n" }))
        .description,
    ).toBe("");
  });
  it("use the folder's name in a shared repository, and not the repository's website", () => {
    const d = detect(
      facts({ "apps/rate_lookup/a.py": "x" }, { folder: "apps/rate_lookup", homepage: "https://x.example" }),
    );
    expect([d.name, d.deployedUrl]).toEqual(["Rate lookup", null]);
  });
  it("keep the repository's name when the folder's says nothing", () => {
    expect(detect(facts({ "apps/web/a.ts": "x" }, { folder: "apps/web" })).name).toBe("Load board web");
  });
  it("only suggest real web addresses", () => {
    const url = (homepage: string) => detect(facts({}, { homepage })).deployedUrl?.value;
    expect(url("app.example.com")).toBe("https://app.example.com");
    for (const bad of [
      "javascript:alert(1)",
      "javascript://x/%0aalert(1)",
      "https://u:p@x.example",
      "https://github.com/a/b",
    ]) {
      expect(url(bad), bad).toBeUndefined();
    }
  });
});

describe("untrusted repositories", () => {
  it("never read a real .env, vendored code or very large files", () => {
    const list = [".env", ".env.local", "node_modules/a/package.json", "package.json"].map((path) => ({
      path,
      size: 10,
    }));
    expect(filesToRead([...list, { path: "requirements.txt", size: 9_000_000 }], "")).toEqual(["package.json"]);
    const many = Array.from({ length: 500 }, (_, i) => ({ path: `a${i}/package.json`, size: 10 }));
    expect(filesToRead([...many, { path: "package.json", size: 10 }], "")).toHaveLength(16);
    expect(filesToRead([...many, { path: "package.json", size: 10 }], "")[0]).toBe("package.json");
  });
  it("never pass on a setting's value", () => {
    const f = facts({ ".env.example": "STRIPE_KEY=sk_live_abc123\nOPENAI_API_KEY='zzz-secret'\n" });
    expect(JSON.stringify(detect(f))).not.toMatch(/sk_live|zzz/);
  });
  it("survive broken or odd files", () => {
    for (const text of [
      "{",
      "[]",
      "null",
      '{"dependencies":"x","description":{}}',
      '{"dependencies":{"__proto__":"1"}}',
    ]) {
      expect(detect(facts({ "package.json": text })).systems).toEqual([]);
    }
  });
  it("strip hidden and direction-changing characters", () => {
    expect(detect(facts({}, { repoDescription: "Safe\u202E\u200B\u0000 text\nhere" })).description).toBe(
      "Safe text here",
    );
  });
  it("stay quick on files written to be slow", () => {
    const f = facts({
      "README.md": `${"<!--".repeat(20_000)}\n\n${"[".repeat(80_000)}`,
      "pyproject.toml": `[project]\n"${"a".repeat(150_000)}`,
      "requirements.txt": " ".repeat(150_000),
      ".env.example": `${" ".repeat(75_000)}\n${"\t#".repeat(40_000)}`,
    });
    const start = performance.now();
    detect(f);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

it("suggests the person behind most commits, not a bot", () => {
  const c = (name: string, email: string, login: string | null = null) => ({ name, email, login, message: "" });
  const bot = c("lovable-dev[bot]", "x@users.noreply.github.com");
  expect(
    mainAuthor([bot, bot, bot, c("Ana", "ANA@x.example"), c("Ana D", "ana@x.example"), c("Bo", "bo@x.example")]),
  ).toEqual({
    name: "Ana",
    email: "ana@x.example",
    commits: 2,
    of: 6,
  });
  expect(mainAuthor([bot])).toBeNull();
});

describe("names that aren't what they look like", () => {
  it("ignores packages with hidden characters, and refuses . and .. as a branch", () => {
    const text = JSON.stringify({ dependencies: { "@replit/\u202eevil": "1", "@replit/\u0000x": "1" } });
    const facts = {
      repoName: "x",
      repoDescription: null,
      homepage: null,
      folder: "",
      files: [{ path: "package.json", size: 10 }],
      contents: new Map([["package.json", text]]),
      commits: [],
    };
    expect(detect(facts).builder.value).toBe("unknown");
    expect(parseRepo("a/b/tree/..")).toBeNull();
  });
});
