import { writeFile } from "node:fs/promises";
import type { RuleNames, Sarif } from "../excerpts.ts";
import { isBroken, Project } from "./code.ts";
import { OPEN_RULES, openRules } from "./firebase.ts";
import { type Hit, NO_SIGN_IN, openRoutes } from "./routes.ts";
import { GOES_AROUND, NO_ROW_SECURITY, OPEN_POLICY, openTables } from "./supabase.ts";

/**
 * Palouse's own checks, for problems that take more than one file to see: node main.ts <folder> <result.sarif> <read.json>
 * It runs beside the other scanners, in a process of its own, so running out of time or memory ends only this.
 */
export const VERSION = "1.1.0";
export const CHECK_NAMES: RuleNames = new Map([
  [NO_SIGN_IN, { title: "Route that doesn't check who's asking", category: "code" }],
  [NO_ROW_SECURITY, { title: "Database table without row-level security", category: "config" }],
  [OPEN_POLICY, { title: "Database policy that lets everyone in", category: "config" }],
  [GOES_AROUND, { title: "Skips row-level security", category: "config" }],
  [OPEN_RULES, { title: "Open Firebase rules", category: "config" }],
]);

const LEVEL: Record<Hit["severity"], string> = { critical: "error", high: "error", medium: "warning", low: "note" };
export const toSarif = (hits: Hit[]): Sarif => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { rules: [...CHECK_NAMES.keys()].map((id) => ({ id })) } },
      results: hits.map((h) => ({
        ruleId: h.rule,
        level: LEVEL[h.severity],
        message: { text: h.message },
        properties: { confidence: h.confidence, severity: h.severity },
        locations: [{ physicalLocation: { artifactLocation: { uri: h.path }, region: { startLine: h.line } } }],
      })),
    },
  ],
});

/** Files with routes in them that the parser couldn't read all of. In any other file it makes no difference here. */
const ROUTES = /\b(express|hono|fastapi|flask)\b|\/route\.[cm]?[jt]sx?$|\/pages\/api\/|["']use server["']/i;
const unread = (project: Project) => [
  ...project.unread,
  ...[...project.files.values()].filter((f) => ROUTES.test(`${f.path}\n${f.text}`) && isBroken(f)).map((f) => f.path),
];

if (import.meta.main) {
  const [root = "", output = "", read = ""] = process.argv.slice(2);
  if (root === "--version") console.log(VERSION);
  else {
    const project = await Project.read(root);
    const [supabase, firebase] = [openTables(project.texts), openRules(project.texts)];
    await writeFile(output, JSON.stringify(toSarif([...openRoutes(project), ...supabase.hits, ...firebase.hits])));
    await writeFile(read, JSON.stringify([...unread(project), ...supabase.unread, ...firebase.unread]));
  }
}
