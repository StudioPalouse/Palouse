import { writeFile } from "node:fs/promises";
import type { RuleNames, Sarif } from "../excerpts.ts";
import { isBroken, Project } from "./code.ts";
import { type Hit, NO_SIGN_IN, openRoutes } from "./routes.ts";

/**
 * Palouse's own checks, for problems that take more than one file to see: node main.ts <folder> <result.sarif> <read.json>
 * It runs beside the other scanners, in a process of its own, so running out of time or memory ends only this.
 */
export const VERSION = "1.0.0";
export const CHECK_NAMES: RuleNames = new Map([
  [NO_SIGN_IN, { title: "Route that doesn't check who's asking", category: "code" }],
]);

const LEVEL: Record<Hit["severity"], string> = { high: "error", medium: "warning", low: "note" };
export const toSarif = (hits: Hit[]): Sarif => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { rules: [...CHECK_NAMES.keys()].map((id) => ({ id })) } },
      results: hits.map((h) => ({
        ruleId: h.rule,
        level: LEVEL[h.severity],
        message: { text: h.message },
        properties: { confidence: h.confidence },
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
    await writeFile(output, JSON.stringify(toSarif(openRoutes(project))));
    await writeFile(read, JSON.stringify(unread(project)));
  }
}
