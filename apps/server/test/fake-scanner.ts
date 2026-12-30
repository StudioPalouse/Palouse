import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";

/**
 * Stands in for the scanner container in the browser tests. Whatever it's given, it answers with
 * scan-result.json, which the real scanner made from fixtures/react-supabase.
 */
await Promise.all(["in", "out"].map((d) => mkdir(`/jobs/${d}`, { recursive: true })));
/** Both screen sizes scan their app with this answer, so there's an address for each of them to name. */
const host = (name: string, line: number) => ({ kind: "host", name, path: "src/api.ts", line, called: true });
const answer = JSON.stringify({
  ...JSON.parse(await readFile("/scan-result.json", "utf8")),
  signs: {
    list: [
      host("api.twilio.com", 12),
      host("*.zendesk.com", 20),
      host("desktop.ridgeline.net", 31),
      host("phone.ridgeline.net", 32),
    ],
    complete: true,
  },
  packages: {
    list: [
      { ecosystem: "npm", name: "marked", version: "0.3.5", path: "package-lock.json", direct: true, dev: false },
      { ecosystem: "npm", name: "minimist", version: "1.2.0", path: "package-lock.json", direct: true, dev: true },
    ],
    missing: [{ path: "old/bun.lockb", why: "unread" }],
    cut: false,
  },
});
/** What the real one adds when the AI review is on. */
const source = {
  files: [{ path: "src/Notes.tsx", text: await readFile("/Notes.tsx", "utf8"), cut: false }],
  left: [],
  leftCount: 0,
  imports: [
    { name: "marked", files: ["src/Notes.tsx"] },
    { name: "minimist", files: [] },
  ],
};
for (;;) {
  for (const file of (await readdir("/jobs/in")).filter((f) => f.endsWith(".json"))) {
    const id = file.slice(0, -5);
    const { review } = JSON.parse(await readFile(`/jobs/in/${file}`, "utf8"));
    // Long enough for the page to show that it's running.
    await new Promise((r) => setTimeout(r, 2_500));
    await rm(`/jobs/in/${file}`, { force: true });
    await writeFile(`/jobs/out/${id}.part`, review ? JSON.stringify({ ...JSON.parse(answer), source }) : answer);
    await rename(`/jobs/out/${id}.part`, `/jobs/out/${id}.json`);
  }
  await new Promise((r) => setTimeout(r, 200));
}
