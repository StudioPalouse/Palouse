import { z } from "zod";

/** What a customer calls one of their own scanners, such as "codeql" or "codeql-python". */
export const OUTSIDE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const NAMES: Record<string, string> = {
  codeql: "CodeQL",
  snyk: "Snyk",
  "snyk-code": "Snyk Code",
  "snyk-open-source": "Snyk Open Source",
  semgrep: "Semgrep",
  sonarqube: "SonarQube",
};
export const outsideLabel = (name: string) => (Object.hasOwn(NAMES, name) ? NAMES[name] : undefined) ?? name;
/** Kept with each finding. The prefix keeps a customer's own Trivy apart from the one that Palouse runs. */
export const outsideTool = (name: string) => `outside:${name}`;
export const outsideName = (tool: string) => (tool.startsWith("outside:") ? tool.slice("outside:".length) : null);

const name = z
  .string("Say which tool it's from, such as codeql")
  .trim()
  .toLowerCase()
  .regex(OUTSIDE_NAME, "Use letters, numbers and dashes for the tool, such as codeql or snyk-code");
/** The file itself is the body of the request. */
export const sendResultsQuery = z
  .strictObject({
    tool: name,
    commit: z
      .string("Say which commit the tool looked at")
      .trim()
      .toLowerCase()
      .regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, "Send the whole commit id"),
    /** As GitHub writes it, too: refs/heads/main, or refs/pull/7/merge for a pull request. */
    branch: z.string("Say which branch it's from").trim().min(1, "Say which branch it's from").max(300),
    pull: z.coerce.number().int().positive().max(2_147_483_647).optional(),
  })
  .transform(({ branch, pull, ...rest }) => {
    const ref = /^refs\/pull\/(\d{1,9})\//.exec(branch)?.[1];
    return { ...rest, branch: branch.replace(/^refs\/heads\//, ""), pull: pull ?? (ref ? Number(ref) : null) };
  });
export type SendResultsQuery = z.output<typeof sendResultsQuery>;
export const clearResultsInput = z.strictObject({ tool: name });
export type ClearResultsInput = z.input<typeof clearResultsInput>;

/** When one of the customer's own scanners last sent something about an app. */
export type OutsideScanner = {
  tool: string;
  scanId: string;
  status: "done" | "failed";
  commit: string | null;
  finishedAt: string;
  /** False when that was about a repo or branch that the app isn't linked to anymore. */
  current: boolean;
  /** Its findings that are still in the code. */
  findings: number;
};
