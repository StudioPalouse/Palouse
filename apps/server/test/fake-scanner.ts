import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";

/**
 * Stands in for the scanner container in the browser tests. Whatever it's given, it answers with
 * scan-result.json, which the real scanner made from fixtures/react-supabase.
 */
await Promise.all(["in", "out"].map((d) => mkdir(`/jobs/${d}`, { recursive: true })));
type Rule = { id: string; defaultConfiguration: { level: string }; properties: { tags: string[] } };
type Run = { tool: { driver: { rules: Rule[] } } };
type Tool = { name: string; sarif?: { runs: Run[] } };
/** Both screen sizes scan their app with this answer, so there's an address for each of them to name. */
const host = (name: string, line: number) => ({ kind: "host", name, path: "src/api.ts", line, called: true });
const recorded = JSON.parse(await readFile("/scan-result.json", "utf8"));
/** The AI review rules this one out. It's made serious and certain here, so that it blocks until a reviewer agrees. */
const rule = recorded.tools
  .flatMap((t: Tool) => t.sarif?.runs ?? [])
  .flatMap((r: Run) => r.tool.driver.rules)
  .find((r: Rule) => r.id === "rules.palouse-raw-html");
rule.defaultConfiguration.level = "error";
rule.properties.tags = rule.properties.tags.filter((t: string) => t !== "low CONFIDENCE");
const answer = JSON.stringify({
  ...recorded,
  signs: {
    list: [
      host("api.twilio.com", 12),
      host("*.zendesk.com", 20),
      host("desktop.ridgeline.net", 31),
      host("phone.ridgeline.net", 32),
    ],
    complete: true,
  },
  agentFiles: [{ path: "AGENTS.md", from: "0123456789abcdef", edited: false }],
  packages: {
    list: [
      { ecosystem: "npm", name: "marked", version: "0.3.5", path: "package-lock.json", direct: true, dev: false },
      { ecosystem: "npm", name: "minimist", version: "1.2.0", path: "package-lock.json", direct: true, dev: true },
    ],
    missing: [{ path: "old/bun.lockb", why: "unread" }],
    cut: false,
  },
});
/** What it says about policies: the sample app has `marked`, and nobody can tell which addresses it calls. */
type Asked = { kind: string; names: string[] };
const withPolicies = (given: string, asked: Asked[]) => {
  const result = JSON.parse(given);
  const run = result.tools.find((t: Tool) => t.name === "palouse").sarif.runs[0];
  asked.forEach((c, check) => {
    if (c.kind !== "forbid_package" || !c.names.includes("marked")) return;
    run.results = [
      ...(run.results ?? []),
      {
        ruleId: "palouse-standard",
        message: { text: "The app asks for marked." },
        properties: { check, name: "marked", confidence: "high", severity: "medium" },
        locations: [{ physicalLocation: { artifactLocation: { uri: "package.json" } } }],
      },
    ];
  });
  const standards = asked.map((c) => (c.kind.endsWith("_host") ? { ok: false, why: "code" } : { ok: true, why: null }));
  return { ...result, standards };
};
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
    const { review, standards = [] } = JSON.parse(await readFile(`/jobs/in/${file}`, "utf8"));
    // Long enough for the page to show that it's running.
    await new Promise((r) => setTimeout(r, 2_500));
    await rm(`/jobs/in/${file}`, { force: true });
    await writeFile(
      `/jobs/out/${id}.part`,
      JSON.stringify({ ...withPolicies(answer, standards), ...(review && { source }) }),
    );
    await rename(`/jobs/out/${id}.part`, `/jobs/out/${id}.json`);
  }
  await new Promise((r) => setTimeout(r, 200));
}
