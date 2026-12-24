import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";

/**
 * Stands in for the scanner container in the browser tests. Whatever it's given, it answers with
 * scan-result.json, which the real scanner made from fixtures/react-supabase.
 */
await Promise.all(["in", "out"].map((d) => mkdir(`/jobs/${d}`, { recursive: true })));
const answer = await readFile("/scan-result.json");
for (;;) {
  for (const file of (await readdir("/jobs/in")).filter((f) => f.endsWith(".json"))) {
    const id = file.slice(0, -5);
    // Long enough for the page to show that it's running.
    await new Promise((r) => setTimeout(r, 2_500));
    await rm(`/jobs/in/${file}`, { force: true });
    await writeFile(`/jobs/out/${id}.part`, answer);
    await rename(`/jobs/out/${id}.part`, `/jobs/out/${id}.json`);
  }
  await new Promise((r) => setTimeout(r, 200));
}
