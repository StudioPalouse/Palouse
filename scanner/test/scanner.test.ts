import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { addExcerpts, compact, dropPublicKeys, readNames, redactAll, type Sarif, secretsIn } from "../src/excerpts.ts";
import { extract, LIMITS, safePath } from "../src/extract.ts";

type Entry = { name: string; body?: string; type?: string; link?: string; size?: number };
function tar(entries: Entry[]) {
  return gzipSync(
    Buffer.concat([
      ...entries.flatMap(({ name, body = "", type = "0", link = "", size }) => {
        const header = Buffer.alloc(512);
        header.write(name, 0, 100);
        header.write(`${(size ?? Buffer.byteLength(body)).toString(8).padStart(11, "0")}\0`, 124);
        header.write(type, 156);
        header.write(link, 157);
        const data = Buffer.from(body);
        return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
      }),
      Buffer.alloc(1024),
    ]),
  );
}
async function unpack(entries: Entry[], folder = "", limits = LIMITS) {
  const box = await mkdtemp(join(tmpdir(), "palouse-extract-"));
  await writeFile(join(box, "in.tar.gz"), tar(entries));
  const out = join(box, "out");
  const result = await extract(join(box, "in.tar.gz"), out, folder, limits);
  const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  return { result, out, files: files.map((f) => join(f.parentPath, f.name).slice(out.length + 1)).sort() };
}

describe("unpacking someone else's archive", () => {
  it("writes ordinary files and leaves out everything else", async () => {
    const { files, result, out } = await unpack([
      { name: "repo/src/a.ts", body: "ok" },
      { name: "repo/../../escape", body: "no" },
      { name: "/etc/passwd", body: "no" },
      { name: "repo/link", type: "2", link: "/etc/passwd" },
      { name: "repo/hard", type: "1", link: "repo/src/a.ts" },
      { name: "repo/device", type: "3" },
      { name: "repo/.git/config", body: "no" },
    ]);
    expect(files).toEqual(["src/a.ts"]);
    expect(result.links).toBe(2);
    // Counts what GitHub sent, even what isn't scanned.
    expect(result.seen).toBe(4);
    expect(await readFile(join(out, "src/a.ts"), "utf8")).toBe("ok");
  });

  it("ignores files that tell scanners to look away", async () => {
    const names = [
      ".semgrepignore",
      ".gitleaks.toml",
      ".gitleaksignore",
      ".trivyignore",
      "trivy.yaml",
      "a/osv-scanner.toml",
    ];
    const { files } = await unpack([...names, "a/b.ts"].map((n) => ({ name: `repo/${n}`, body: "x" })));
    expect(files).toEqual(["a/b.ts"]);
  });

  it("keeps to one folder when asked", async () => {
    const entries = ["apps/a/x.ts", "apps/ab/y.ts", "z.ts"].map((n) => ({ name: `repo/${n}`, body: "x" }));
    expect((await unpack(entries, "apps/a")).files).toEqual(["apps/a/x.ts"]);
    await expect(unpack(entries, "nope")).rejects.toThrow("no files in that folder");
  });

  it("stops at the limits, and on an archive that's cut short", async () => {
    const big = Array.from({ length: 5 }, (_, i) => ({ name: `repo/${i}`, body: "x".repeat(1000) }));
    await expect(unpack(big, "", { ...LIMITS, files: 4 })).rejects.toThrow("too many files");
    await expect(unpack(big, "", { ...LIMITS, totalBytes: 3000 })).rejects.toThrow("too large");
    expect((await unpack(big, "", { ...LIMITS, fileBytes: 999 }).catch((e) => e)).message).toMatch(/no files/);
    await expect(unpack([{ name: "repo/a", body: "x", size: 5000 }])).rejects.toThrow("ends too soon");
  });

  it("refuses names that mean something else on disk", () => {
    for (const name of ["repo/a\0b", "repo/a\\b", "repo/a/../../b", `repo/${"x".repeat(300)}`]) {
      expect(safePath(name, "")).toBeNull();
    }
  });
});

const sarifWith = (ruleId: string, text: string): Sarif => ({
  version: "2.1.0",
  runs: [
    {
      results: [
        {
          ruleId,
          locations: [
            { physicalLocation: { artifactLocation: { uri: "a" }, region: { startLine: 1, snippet: { text } } } },
          ],
        },
      ],
    },
  ],
});
const jwt = (role: string) => {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ iss: "supabase", role })}.c2lnbmF0dXJl`;
};

describe("secrets", () => {
  it("are taken out of everything, every line of them", () => {
    const secrets = secretsIn(sarifWith("private-key", "-----BEGIN KEY-----\nabcdefghij\nklmnopqrst"));
    const out = JSON.stringify(redactAll({ a: ["x abcdefghij y"], b: { c: "klmnopqrst" } }, secrets));
    expect(out).not.toMatch(/abcdefghij|klmnopqrst/);
  });

  it("leave nothing behind where a long line is cut short", async () => {
    const root = await mkdtemp(join(tmpdir(), "palouse-excerpt-"));
    const secret = "abcdefghijklmnopqrstuvwxyz".repeat(4);
    await writeFile(join(root, "a.ts"), `${" ".repeat(250)}${secret} after`);
    const sarif = sarifWith("r", "");
    const at = sarif.runs[0]?.results?.[0]?.locations?.[0]?.physicalLocation;
    if (at) at.artifactLocation = { uri: "a.ts" };
    await addExcerpts(sarif, root, [secret]);
    expect(JSON.stringify(sarif)).not.toContain("abcdef");
    expect(JSON.stringify(sarif)).toContain("secret removed");
  });

  it("don't include keys that are public by design", () => {
    const left = (rule: string, text: string) => {
      const sarif = sarifWith(rule, text);
      dropPublicKeys(sarif);
      return sarif.runs[0]?.results?.length;
    };
    expect(left("jwt", jwt("anon"))).toBe(0);
    expect(left("generic-api-key", "sb_publishable_abc123")).toBe(0);
    expect(left("jwt", jwt("service_role"))).toBe(1);
    expect(left("jwt", `${jwt("anon")} ${jwt("service_role")}`)).toBe(1);
    expect(left("generic-api-key", "sb_secret_abc123")).toBe(1);
    expect(left("aws-access-token", "sb_publishable_abc123")).toBe(1);
  });
});

describe("what's sent back", () => {
  it("says when results were cut", () => {
    const one = sarifWith("r", "x").runs[0]?.results?.[0];
    if (!one) throw new Error("no result");
    const { sarif, truncated } = compact({ version: "2.1.0", runs: [{ results: Array(1_500).fill(one) }] }, new Map());
    expect([sarif.runs[0]?.results?.length, truncated]).toEqual([1_000, true]);
  });

  it("names every one of our rules", async () => {
    for (const file of ["javascript.yaml", "python.yaml"]) {
      const yaml = await readFile(new URL(`../../packages/rules/${file}`, import.meta.url), "utf8");
      const names = readNames(yaml);
      expect([...names.keys()]).toEqual([...yaml.matchAll(/^ {2}- id: (.+)$/gm)].map((m) => m[1]));
      for (const { title, category } of names.values()) {
        expect(title.length).toBeGreaterThan(5);
        expect(["code", "config"]).toContain(category);
      }
    }
  });
});
