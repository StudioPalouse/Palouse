import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSource } from "../src/source.ts";

async function read(
  files: Record<string, string>,
  { secrets = [] as string[], packages = [] as string[], limits = { total: 10_000, file: 1_000, doc: 100 } } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "palouse-source-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const source = await readSource(
    root,
    secrets,
    packages.map((name) => ({ name, path: "package-lock.json" })),
    limits,
  );
  return { ...source, text: Object.fromEntries(source.files.map((f) => [f.path, f.text])) };
}

describe("the code for the AI review", () => {
  it("takes the app's own files and leaves out the rest", async () => {
    const { text, leftCount } = await read({
      "src/api/users.ts": "app.get()",
      "README.md": "About",
      "package.json": "{}",
      "package-lock.json": "{}",
      "node_modules/x/index.js": "x",
      "dist/app.js": "x",
      "src/users.test.ts": "x",
      "logo.png": "x",
      "deploy.pem": "x",
    });
    expect(Object.keys(text)).toEqual(["package.json", "README.md", "src/api/users.ts"]);
    expect(leftCount).toBe(0);
  });

  it("holds no secrets and no values of settings", async () => {
    const { text } = await read(
      { "src/a.ts": 'const key = "sk_notreal_123456"', ".env": "# mine\nAPI_KEY=abc\nexport PASS=hunter22\n" },
      { secrets: ["sk_notreal_123456"] },
    );
    expect(text["src/a.ts"]).toBe('const key = "[secret removed]"');
    expect(text[".env"]).toBe("\nAPI_KEY=[value removed]\nPASS=[value removed]\n");
  });

  it("starts with the files that take input when not everything fits, and says what's missing", async () => {
    const filler = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`src/a${i}.ts`, `export const a = "${"x".repeat(80)}";\n`]),
    );
    const { text, left, leftCount } = await read(
      { ...filler, "src/z/api/pay.ts": "app.post('/pay', (req) => fetch(req.body.url))\n" },
      { limits: { total: 600, file: 500, doc: 100 } },
    );
    expect(text["src/z/api/pay.ts"]).toBeDefined();
    expect(Object.values(text).join("").length).toBeLessThanOrEqual(600);
    expect(leftCount).toBe(21 - Object.keys(text).length);
    expect(left).toHaveLength(leftCount);
  });

  it("marks a file that was cut", async () => {
    const { files } = await read({ "src/long.ts": "line one\n".repeat(200) });
    expect(files[0]).toMatchObject({ cut: true });
    expect(files[0]?.text.endsWith("line one\n")).toBe(true);
  });

  it("says which files import a package", async () => {
    const { imports } = await read(
      { "src/a.ts": 'import x from "lodash/get"', "src/b.test.ts": 'import y from "marked"' },
      { packages: ["lodash", "marked"] },
    );
    expect(imports).toEqual([
      { name: "lodash", files: ["src/a.ts"] },
      { name: "marked", files: [] },
    ]);
  });
});
