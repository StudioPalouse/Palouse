import { readFile, writeFile } from "node:fs/promises";
import type { RuleNames, Sarif } from "../excerpts.ts";
import type { Packages } from "../packages.ts";
import { readSettings } from "../settings.ts";
import { isBroken, Project } from "./code.ts";
import { OPEN_CORS, openCors } from "./cors.ts";
import { committedEnvFiles, ENV_FILE } from "./env-files.ts";
import { OPEN_RULES, openRules } from "./firebase.ts";
import { missingHeaders, NO_HEADERS } from "./headers.ts";
import { hostRules } from "./hosts.ts";
import { BASE_IMAGE, unapprovedImages } from "./images.ts";
import { KEY_MAYBE, KEY_SENT, openKeys, SETTING, type Value } from "./keys.ts";
import { type Hit, NO_SIGN_IN, openRoutes, routesOf } from "./routes.ts";
import { type Answer, checkStandards, STANDARD, type StandardHit } from "./standards.ts";
import { GOES_AROUND, NO_ROW_SECURITY, OPEN_POLICY, openTables } from "./supabase.ts";
import { type Signs, signsIn } from "./uses.ts";

/**
 * Palouse's own checks, for problems that take more than one file to see: node main.ts <folder> <result.sarif> <read.json> [settings] [packages.json]
 * It runs beside the other scanners, in a process of its own, so running out of time or memory ends only this.
 */
export const VERSION = "1.5.0";
export const CHECK_NAMES: RuleNames = new Map([
  [NO_SIGN_IN, { title: "Route that doesn't check who's asking", category: "code" }],
  [NO_ROW_SECURITY, { title: "Database table without row-level security", category: "config" }],
  [OPEN_POLICY, { title: "Database policy that lets everyone in", category: "config" }],
  [GOES_AROUND, { title: "Skips row-level security", category: "config" }],
  [OPEN_RULES, { title: "Open Firebase rules", category: "config" }],
  [OPEN_CORS, { title: "Other sites can read the app's answers", category: "config" }],
  [NO_HEADERS, { title: "Security headers not found in the code", category: "config" }],
  [ENV_FILE, { title: "Settings file in the repo", category: "config" }],
  [BASE_IMAGE, { title: "Base image that isn't on your list", category: "config" }],
  [STANDARD, { title: "Doesn't follow a policy", category: "standards" }],
  [KEY_SENT, { title: "Secret key sent to the browser", category: "secrets" }],
  [KEY_MAYBE, { title: "Secret key that may reach the browser", category: "secrets" }],
  [SETTING, { title: "Secret setting with a public name", category: "secrets" }],
]);

/** What the job that runs this needs besides the findings. */
export type Report = {
  unread: string[];
  values: Value[];
  signs: Signs | null;
  unknownImages: string[];
  /** One for each check that was asked for, in the same order. Null when they couldn't be read. */
  standards: Answer[] | null;
};

const LEVEL: Record<Hit["severity"], string> = { critical: "error", high: "error", medium: "warning", low: "note" };
export const toSarif = (hits: (Hit | StandardHit)[]): Sarif => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { rules: [...CHECK_NAMES.keys()].map((id) => ({ id })) } },
      results: hits.map((h) => ({
        ruleId: h.rule,
        level: LEVEL[h.severity],
        message: { text: h.message },
        properties: {
          confidence: h.confidence,
          severity: h.severity,
          ...("check" in h ? { check: h.check, name: h.name } : {}),
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: h.path },
              ...(h.line === null ? {} : { region: { startLine: h.line } }),
            },
          },
        ],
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
  const [root = "", output = "", read = "", asked, listed] = process.argv.slice(2);
  if (root === "--version") console.log(VERSION);
  else {
    const settings = readSettings(asked);
    const wanted = settings.standards ?? [];
    const project = await Project.read(root, { others: wanted.length > 0 });
    const [supabase, firebase] = [openTables(project.texts), openRules(project.texts)];
    const keys = openKeys(project);
    const hosts = hostRules(project);
    const routes = routesOf(project);
    const images = unapprovedImages(project, settings.baseImages);
    const packages = listed ? (JSON.parse(await readFile(listed, "utf8")) as Packages | null) : null;
    const standards = checkStandards(project, packages, wanted);
    const hits = [
      ...openRoutes(project, routes),
      ...openCors(project, routes, hosts.rules),
      ...missingHeaders(project),
      ...supabase.hits,
      ...firebase.hits,
      ...keys.hits,
      ...committedEnvFiles(project),
      ...images.hits,
      ...standards.hits,
    ];
    await writeFile(output, JSON.stringify(toSarif(hits)));
    // The values stay in the scanner, where the job takes them out of every result.
    const report: Report = {
      unread: [...unread(project), ...supabase.unread, ...firebase.unread, ...hosts.unread],
      values: keys.values,
      signs: signsIn(project),
      unknownImages: images.unknown,
      standards: settings.standards && standards.answers,
    };
    await writeFile(read, JSON.stringify(report), { mode: 0o600 });
  }
}
