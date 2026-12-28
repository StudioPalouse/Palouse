import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extract, LIMITS } from "../src/extract.ts";

type Entry = {
  name: string;
  body?: string | Buffer;
  mode?: number;
  store?: boolean;
  bytes?: number;
  crc?: number;
  flags?: number;
  method?: number;
};
/** Writes a zip by hand, so that it can also lie. */
function zip(entries: Entry[], { comment = "", count = entries.length } = {}) {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const body = Buffer.from(e.body ?? "");
    const packed = e.store ? body : deflateRawSync(body);
    const name = Buffer.from(e.name);
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(e.flags ?? 0, 2);
    about.writeUInt16LE(e.method ?? (e.store ? 0 : 8), 4);
    about.writeUInt32LE(e.crc ?? crc32(body), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(e.bytes ?? body.length, 18);
    about.writeUInt16LE(name.length, 22);
    const entry = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), about, name, packed]);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(((e.mode ?? 0) << 16) >>> 0, 6);
    rest.writeUInt32LE(at, 10);
    list.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), about, rest, name);
    files.push(entry);
    at += entry.length;
  }
  const listed = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(at, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...files, listed, end, Buffer.from(comment)]);
}
async function unpack(archive: Buffer, limits = LIMITS) {
  const box = await mkdtemp(join(tmpdir(), "palouse-unzip-"));
  await writeFile(join(box, "in.tar.gz"), archive);
  const out = join(box, "out");
  const result = await extract(join(box, "in.tar.gz"), out, "", limits);
  const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  // Nothing may land next to the folder it was given.
  expect((await readdir(box)).sort()).toEqual(["in.tar.gz", "out"]);
  return { result, out, files: files.map((f) => join(f.parentPath, f.name).slice(out.length + 1)).sort() };
}
const LINK = 0o120777;

describe("unpacking an uploaded zip", () => {
  it("writes ordinary files, packed or not, and leaves out links and what the system added", async () => {
    const { files, result, out } = await unpack(
      zip(
        [
          { name: "src/" },
          { name: "src/a.ts", body: "one", mode: 0o100644 },
          { name: "src\\b.ts", body: "two", store: true },
          { name: "empty.txt" },
          { name: "link", body: "/etc/passwd", mode: LINK },
          { name: ".git/config", body: "no" },
          { name: ".gitleaksignore", body: "no" },
          { name: "__MACOSX/src/._a.ts", body: "no" },
          { name: "src/.DS_Store", body: "no" },
        ],
        { comment: "made by hand" },
      ),
    );
    expect(files).toEqual(["empty.txt", "src/a.ts", "src/b.ts"]);
    expect(result).toMatchObject({ files: 3, links: 1 });
    expect(await readFile(join(out, "src/a.ts"), "utf8")).toBe("one");
    expect(await readFile(join(out, "src/b.ts"), "utf8")).toBe("two");
  });

  it("drops a folder that everything is in, and only then", async () => {
    expect((await unpack(zip([{ name: "app/a.ts" }, { name: "app/src/b.ts" }]))).files).toEqual(["a.ts", "src/b.ts"]);
    expect((await unpack(zip([{ name: "app/a.ts" }, { name: "b.ts" }]))).files).toEqual(["app/a.ts", "b.ts"]);
  });

  it("leaves settings files closed and says which there were", async () => {
    const { files, result } = await unpack(
      zip([{ name: ".env", body: "KEY=1" }, { name: "api/.env.local", body: "KEY=2" }, { name: ".env.example" }]),
    );
    expect(files).toEqual([".env.example"]);
    expect(result.left).toEqual([".env", "api/.env.local"]);
  });

  it("unpacks nothing when a file would land somewhere else", async () => {
    for (const name of ["../escape", "a/../../escape", "/etc/passwd", "..\\escape", "C:\\Windows\\x", "a\0b"]) {
      await expect(unpack(zip([{ name: "ok.ts", body: "ok" }, { name }])), name).rejects.toThrow(
        "outside its own folder",
      );
    }
  });

  it("stops at bombs, whatever they say about themselves", async () => {
    const small = { files: 2, fileBytes: 1_000, totalBytes: 1_500 };
    const zeros = Buffer.alloc(5_000_000);
    // Says it's small.
    await expect(unpack(zip([{ name: "a", body: zeros, bytes: 900 }]), small)).rejects.toThrow("damaged");
    await expect(unpack(zip([{ name: "a", body: zeros, bytes: 0 }]), small)).rejects.toThrow("damaged");
    // Honest, but too much.
    const kilo = Buffer.alloc(1_000);
    await expect(
      unpack(
        zip([
          { name: "a", body: kilo },
          { name: "b", body: kilo },
        ]),
        small,
      ),
    ).rejects.toThrow("too large");
    await expect(unpack(zip(["a", "b", "c"].map((name) => ({ name }))), small)).rejects.toThrow("too many files");
    await expect(unpack(zip([{ name: "a" }], { count: 0xffff }))).rejects.toThrow("too many files");
    const { result, files } = await unpack(
      zip([
        { name: "big", body: zeros },
        { name: "ok", body: "1" },
      ]),
      small,
    );
    expect([files, result.skipped]).toEqual([["ok"], ["big"]]);
  });

  it("never passes over a file it can't read", async () => {
    const ok = { name: "ok.ts", body: "ok" };
    for (const [bad, why] of [
      [{ name: "a", body: "x", flags: 1 }, "kind of zip"],
      [{ name: "a", body: "x", method: 93 }, "kind of zip"],
      [{ name: "a", body: "x", bytes: 0xffffffff }, "kind of zip"],
      [{ name: "a", body: "x", crc: 1 }, "damaged"],
      [{ name: "a", body: "xyz", bytes: 5 }, "damaged"],
      [{ name: "ok.ts", body: "another with the same name" }, "damaged"],
    ] as const) {
      await expect(unpack(zip([ok, bad])), why).rejects.toThrow(why);
    }
    const whole = zip([ok]);
    await expect(unpack(whole.subarray(0, whole.length - 8))).rejects.toThrow("damaged");
    await expect(unpack(whole.subarray(4))).rejects.toThrow();
    await expect(unpack(Buffer.from("PK"))).rejects.toThrow("damaged");
    await expect(unpack(zip([ok], { count: 2 }))).rejects.toThrow("damaged");
    await expect(unpack(zip([{ name: ".env", body: "KEY=1" }]))).rejects.toThrow("no code");
  });
});
