import type { Project } from "./code.ts";
import { routesInScripts } from "./routes-js.ts";
import { routesInPython } from "./routes-python.ts";
import { ASKS_TOKEN, type Framework, type Route, soundsOpen, soundsOpenByName } from "./signs.ts";

/** Something one of our own checks found. */
export type Hit = {
  rule: string;
  path: string;
  line: number;
  severity: "critical" | "high" | "medium" | "low";
  confidence: "high" | "medium" | "low";
  message: string;
};

export const NO_SIGN_IN = "palouse-unauthenticated-route";

/** How to add a check, in the words of each framework. */
const FIX: Record<Framework, string> = {
  next: "Get the session at the top of the handler, such as with auth() or getUser(), and answer 401 when there isn't one.",
  action:
    "Get the session at the top of the function and stop when there isn't one. Hiding the page or the button doesn't protect it.",
  express: "Add middleware that answers 401 when nobody is signed in, before this route or in its list of handlers.",
  hono: "Add middleware that answers 401 when nobody is signed in, and put it above this route. Hono runs them in order.",
  fastapi: "Add a dependency that raises a 401 error when nobody is signed in, such as Depends(get_current_user).",
  flask: "Add @login_required, or a check of your own, directly below the route line. Above it, it does nothing.",
};
const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 120);
const isOpen = (r: Route) =>
  r.framework === "action" ? soundsOpenByName(r.name) : soundsOpen(r.name.split(" ").at(-1) ?? "");

export const routesOf = (project: Project): Route[] => [...routesInScripts(project), ...routesInPython(project)];

/** Handlers that answer anyone. What we aren't sure of is said, and never counts as serious. */
export function openRoutes(project: Project, routes = routesOf(project)): Hit[] {
  return routes.flatMap((route): Hit[] => {
    if (route.check === "yes") return [];
    const inAddress = route.name.split("/").some((part) => /^[[:{<]/.test(part) && ASKS_TOKEN.test(part));
    const r: Route =
      route.check === "no" && inAddress ? { ...route, check: "maybe", hint: "a token in the address" } : route;
    const open = isOpen(r);
    // It gives a fixed answer, so there's nothing to protect.
    if (!r.effect && (r.changes !== true || open)) return [];
    const confidence = r.check === "maybe" || open || !r.effect ? "low" : r.effect === 2 ? "high" : "medium";
    const what =
      r.effect === 2
        ? r.changes
          ? "read or change your data through it"
          : "reach your data through it"
        : "use it and see what it answers";
    const name = r.framework === "action" ? `The server function ${short(r.name)}` : short(r.name);
    const because =
      r.check === "maybe"
        ? `${name} may answer people who aren't signed in. Something here looks like a check (${short(r.hint ?? "not named")}), but Palouse can't tell whether it turns anyone away. If it doesn't, anyone who finds the address can ${what}.`
        : open
          ? `${name} doesn't check who's asking. The name suggests that's on purpose. If it isn't, anyone who finds the address can ${what}.`
          : `${name} doesn't check who's asking, so anyone who finds the address can ${what}.`;
    return [
      {
        rule: NO_SIGN_IN,
        path: r.path,
        line: r.line,
        severity: confidence,
        confidence,
        message: `${because} ${FIX[r.framework]}`,
      },
    ];
  });
}
