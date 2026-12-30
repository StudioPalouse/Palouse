import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { Project } from "../src/checks/code.ts";
import { hostIn, signsIn } from "../src/checks/uses.ts";

const read = (files: Record<string, string>) => {
  const project = new Project();
  for (const [path, text] of Object.entries(files)) project.add(path, text);
  return signsIn(project);
};
const show = (files: Record<string, string>) =>
  read(files).list.map((s) => `${s.kind} ${s.name} ${s.path}:${s.line}${s.called ? " called" : ""}`);

describe("hostIn", () => {
  it("keeps the host and nothing else", () => {
    // Not real. The point is that none of it is kept.
    expect(hostIn("https://user:hunter2@erp.corp.internal:8443/v1?key=abc")).toBe("erp.corp.internal");
    expect(hostIn("postgresql://u:p@db.corp.net:5432/x")).toBe("db.corp.net");
  });
  it("stars the start when it's only known later", () => {
    expect(hostIn(`https://\${account}.suitetalk.api.netsuite.com/x`)).toBe("*.suitetalk.api.netsuite.com");
    expect(hostIn("https://{org}.my.salesforce.com")).toBe("*.my.salesforce.com");
  });
  it.each([
    `https://\${host}/x`,
    `https://api.\${domain}`,
    `https://\${x}.com`,
    "http://10.0.0.1/x",
    "http://localhost:3000",
    "just text",
    "https://",
    "/api/x",
  ])("leaves out %s", (text) => expect(hostIn(text)).toBeNull());
});

describe("signsIn", () => {
  it("finds packages, settings and hosts with their places", () => {
    expect(
      show({
        "src/a.ts": [
          'import Stripe from "stripe/lib/x"; import b from "./b";',
          'const z = await import("@slack/web-api"); const j = require("jsforce");',
          `await fetch(\`https://\${acct}.netsuite.com/x?key=abc\`, { method: "POST" });`,
          "const k = process.env.SALESFORCE_KEY ?? import.meta.env.VITE_OKTA;",
        ].join("\n"),
      }),
    ).toEqual([
      "package stripe src/a.ts:1",
      "package @slack/web-api src/a.ts:2",
      "package jsforce src/a.ts:2",
      "host *.netsuite.com src/a.ts:3 called",
      "setting SALESFORCE_KEY src/a.ts:4",
      "setting VITE_OKTA src/a.ts:4",
    ]);
  });
  it("reads Python", () => {
    expect(
      show({
        "app.py": [
          "from slack_sdk import WebClient",
          "import snowflake.connector",
          'BASE_URL = f"https://{org}.my.salesforce.com/x"',
          'requests.get("https://api.zendesk.com/v2")',
          'c = httpx.Client(base_url="https://inv.corp.net")',
          'T = os.environ["OKTA_KEY"]',
        ].join("\n"),
        "requirements.txt": "psycopg2==2\n# boto3\n",
      }),
    ).toEqual([
      "package py:slack_sdk app.py:1",
      "package py:snowflake.connector app.py:2",
      "host *.my.salesforce.com app.py:3 called",
      "host api.zendesk.com app.py:4 called",
      "host inv.corp.net app.py:5 called",
      "setting OKTA_KEY app.py:6",
      "package psycopg2 requirements.txt:null",
    ]);
  });
  it("leaves out links, comments, tests and documents", async () => {
    const box = await mkdtemp(join(tmpdir(), "uses-"));
    const files = {
      "src/a.tsx": [
        "// https://api.commented.io and process.env.COMMENTED_KEY",
        'export default () => <a href="https://twitter.com/x"><img src="https://img.site.io/a.png" /></a>;',
        'const nav = [{ href: "https://docs.site.io" }];',
      ].join("\n"),
      "src/a.test.ts": 'fetch("https://api.stripe.com/v1"); import x from "stripe";',
      "README.md": "https://api.stripe.com",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(box, path)), { recursive: true });
      await writeFile(join(box, path), text);
    }
    expect(signsIn(await Project.read(box)).list).toEqual([]);
    await rm(box, { recursive: true });
  });
  it("never gives back a setting's value", () => {
    const signs = read({
      ".env": "NETSUITE_TOKEN=not-a-real-one\n",
      "a.ts": 'const API_URL = "https://me:not-a-real-one@erp.corp.net/not-a-real-one";',
    });
    expect(signs.list.map((s) => s.name)).toEqual(["erp.corp.net", "NETSUITE_TOKEN"]);
    expect(JSON.stringify(signs)).not.toContain("not-a-real-one");
  });
  it("says when it couldn't read everything", () => {
    const project = new Project();
    expect(signsIn(project).complete).toBe(true);
    project.unread.add("big.ts");
    expect(signsIn(project).complete).toBe(false);
  });
});
