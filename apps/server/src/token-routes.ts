import type { TokenScope } from "@palouse/schemas";

/** Enough to learn how apps are built here, with no app, finding or person in it. */
const BUILD_CONTEXT = ["GET /standards", "GET /build-context", "GET /design-systems/:id/files/:fileId"];
const READ = [
  ...BUILD_CONTEXT,
  "GET /apps",
  "GET /apps/:id",
  "GET /apps/:id/scans",
  "GET /apps/:id/pull-requests",
  "GET /apps/:id/fix-prompt",
  "GET /apps/:id/agent-files",
  "GET /apps/:id/agent-files/:format",
  "GET /apps/:id/packages",
  "GET /apps/:id/packages/download",
  "GET /packages",
  "GET /design-systems",
  "GET /design-systems/:id",
  "GET /design-systems/:id/versions/:version",
  "GET /scans/:id",
  "GET /findings",
  "GET /findings/:id",
  "GET /systems",
  "GET /systems/:id",
  "GET /systems/:id/updates",
  "GET /systems/:id/logo",
  "GET /starter-catalog",
  "GET /vendors",
  "GET /vendors/:id",
  "GET /use-cases",
  "GET /use-cases/:id",
  "GET /artifacts",
  "GET /artifacts/:id",
  "GET /incidents",
  "GET /incidents/:id",
  "GET /ai/tools",
  "GET /systems/:id/ai",
  "GET /ai/requests",
  "GET /ai/requests/:id",
  "GET /people",
  "GET /people/:id",
  "GET /teams",
  "GET /teams/:id",
  "GET /search",
  "GET /export/:dataset",
];
const WRITE = [
  ...READ,
  "POST /apps",
  "PATCH /apps/:id",
  "POST /apps/:id/scans",
  "POST /apps/:id/source",
  "POST /repo-inspections",
  "POST /systems",
  "POST /systems/:id/updates",
  // These wait for review, whoever's token it is.
  "POST /use-cases",
  "POST /artifacts",
  "POST /ai/requests",
  "POST /systems/:id/ai/usage",
];

/**
 * Every route that an API token can use. A route that isn't here is closed to them, so a new one stays closed
 * until someone decides otherwise. Never add one that approves, waives, publishes, manages people or makes tokens.
 */
export const TOKEN_ROUTES: Record<TokenScope, readonly string[]> = {
  "build-context": BUILD_CONTEXT,
  read: READ,
  write: WRITE,
  // For one app, which the route checks. A token that writes can't do this, or an agent could vouch for its own code.
  "results:write": ["POST /apps/:id/results"],
};

export const mayUse = (scope: TokenScope, method: string, path: string) =>
  TOKEN_ROUTES[scope].some((route) => {
    const [verb, pattern = ""] = route.split(" ");
    const [want, got] = [pattern.split("/"), path.split("/")];
    return (
      verb === method && want.length === got.length && want.every((w, i) => (w[0] === ":" ? got[i] : w === got[i]))
    );
  });
