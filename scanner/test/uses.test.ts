import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { originsOf } from "../src/origins.ts";
import { isDevList, isTestPath, readUses } from "../src/uses.ts";

async function folder(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "palouse-uses-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}
/** What a repo with these files says about one package: listed as needed by the app, and as a development tool. */
async function live(name: string, files: Record<string, string>) {
  const uses = await readUses(await folder(files), "", [name]);
  return [uses.isLive(name, "app"), uses.isLive(name, "tools")];
}

describe("which packages are part of the live app", () => {
  it("trusts what the code uses over how the package is listed", async () => {
    expect(await live("react", { "src/main.tsx": 'import React from "react";' })).toEqual([true, true]);
    expect(await live("react", { "src/main.tsx": "import('react/jsx-runtime')" })).toEqual([true, true]);
    expect(await live("react", { "src/main.tsx": 'import "react-dom"' })).toEqual([true, false]);
  });

  it("doesn't count tests and settings as the app", async () => {
    expect(await live("vite", { "vite.config.ts": 'import { defineConfig } from "vite"' })).toEqual([false, false]);
    expect(await live("msw", { "src/api.test.ts": 'import "msw"' })).toEqual([true, false]);
    expect(await live("vite", { "server/vite.ts": 'import { createServer } from "vite"' })).toEqual([true, true]);
  });

  it("notices a build tool that a host runs", async () => {
    const pkg = (start: string) => JSON.stringify({ scripts: { start, dev: "vite --host", build: "vite build" } });
    expect(await live("vite", { "package.json": pkg("vite") })).toEqual([false, false]);
    expect(await live("vite", { "package.json": pkg("npm run dev"), Procfile: "web: npm start" })).toEqual([
      true,
      true,
    ]);
    expect(await live("vite", { Dockerfile: 'FROM node\nRUN npx vite build\nCMD ["vite", "preview"]' })).toEqual([
      true,
      true,
    ]);
    expect(await live("vite", { Dockerfile: 'RUN vite build\nCMD ["node", "server.js"]' })).toEqual([false, false]);
    expect(await live("vite", { "package.json": pkg("vite build && node ."), Procfile: "web: npm start" })).toEqual([
      false,
      false,
    ]);
  });

  it("knows a static Astro site from one with a server", async () => {
    const page = { "src/pages/index.astro": '---\nimport type { Props } from "astro";\n---' };
    const config = (text: string) => ({ ...page, "astro.config.mjs": `export default defineConfig({ ${text} })` });
    expect(await live("astro", config("site: 'https://example.com'"))).toEqual([false, false]);
    expect(await live("astro", config("adapter: node()"))).toEqual([true, true]);
    expect(await live("astro", config('output: "server"'))).toEqual([true, true]);
    expect(await live("astro", page)).toEqual([true, true]);
  });

  it("says it doesn't know when it couldn't read everything", async () => {
    const files = { "src/big.js": "x".repeat(5_000_001) };
    expect(await live("vite", files)).toEqual([null, null]);
    expect(await live("react", files)).toEqual([true, null]);
  });

  it("follows the lockfile from what's live, and leaves out what a package only can work with", async () => {
    const root = await folder({
      "web/src/main.ts": 'import "next"',
      "web/package-lock.json": JSON.stringify({
        packages: {
          "": { dependencies: { next: "1" }, devDependencies: { vitest: "1" } },
          "node_modules/next": {
            version: "1.0.0",
            dependencies: { shared: "1" },
            peerDependencies: { vitest: "*", react: "*" },
            peerDependenciesMeta: { vitest: { optional: true } },
          },
          "node_modules/vitest": { version: "1.0.0", dependencies: { shared: "1", tool: "1" } },
          "node_modules/shared": { version: "1.0.0" },
          "node_modules/tool": { version: "1.0.0" },
          "node_modules/react": { version: "1.0.0" },
        },
      }),
    });
    const names = ["next", "vitest", "shared", "tool", "react"];
    const found = await originsOf(
      root,
      names.map((name) => ({ name, path: "web/package-lock.json" })),
    );
    expect(Object.fromEntries(found.map((o) => [o.name, o.live]))).toEqual({
      next: true,
      vitest: false,
      shared: true,
      tool: false,
      react: true,
    });
  });

  it("doesn't take a page or route for a test because of its name", () => {
    const tests = ["test/a.ts", "apps/web/tests/a.ts", "src/a.spec.tsx", "e2e/x.ts", "app/tests/test_main.py"];
    const not = ["app/test/page.tsx", "src/pages/test/index.astro", "src/latest/a.ts", "pages/a.test.ts", "contest.py"];
    expect(tests.filter(isTestPath)).toEqual(tests);
    expect(not.filter(isTestPath)).toEqual([]);
    expect(["requirements-dev.txt", "requirements/test.txt"].filter(isDevList)).toHaveLength(2);
    expect(isDevList("requirements.txt")).toBe(false);
  });
});
