import "./styles.css";
import { mustSetUpTwoStep } from "@palouse/schemas";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
  Link,
  Outlet,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, currentOrg, queries, queryClient } from "./api.ts";
import { Door, Shell } from "./layout.tsx";
import { Account } from "./pages/account.tsx";
import { Activity } from "./pages/activity.tsx";
import { EditApp, NewAppByHand } from "./pages/app-form.tsx";
import { AppDetail, Apps } from "./pages/apps.tsx";
import { AcceptInvitation, ForgotPassword, ResetPassword, SignIn } from "./pages/door.tsx";
import { FindingDetail, Findings, ScanDetail } from "./pages/findings.tsx";
import { Organization } from "./pages/organization.tsx";
import { Members } from "./pages/people.tsx";
import { AiPolicy, SecurityPolicy } from "./pages/policies.tsx";
import { LinkRepo, NewApp } from "./pages/repo.tsx";
import { SignUp } from "./pages/sign-up.tsx";
import { Standards } from "./pages/standards.tsx";
import { Systems } from "./pages/systems.tsx";
import { SetUpTwoStep } from "./pages/two-step.tsx";
import { Welcome } from "./pages/welcome.tsx";

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound });
const at = <P extends string>(path: P, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => root, path, component });

/** Who's signed in and where, sending them to whatever has to happen first. */
async function enter() {
  const me = await queryClient.ensureQueryData(queries.me).catch((error) => {
    if (error instanceof ApiError && error.status === 401) throw redirect({ to: "/sign-in" });
    throw error;
  });
  const org = currentOrg.pick(me.organizations);
  if (!org) throw redirect({ to: "/no-organization" });
  // Kept, so that requests name the organization that's on screen and not one they've left.
  currentOrg.set(org.id);
  if (mustSetUpTwoStep(org, me.user)) throw redirect({ to: "/two-step" });
  return { choosing: org.role === "admin" && !org.onboarded };
}

const shell = createRoute({
  getParentRoute: () => root,
  id: "shell",
  component: Shell,
  beforeLoad: async () => {
    if ((await enter()).choosing) throw redirect({ to: "/welcome" });
  },
});
const welcome = createRoute({
  getParentRoute: () => root,
  path: "/welcome",
  component: Welcome,
  beforeLoad: async () => {
    if (!(await enter()).choosing) throw redirect({ to: "/" });
  },
});
const page = <P extends string>(path: P, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => shell, path, component });

const router = createRouter({
  routeTree: root.addChildren([
    at("/sign-in", SignIn),
    at("/forgot-password", ForgotPassword),
    at("/reset-password", ResetPassword),
    at("/invite", AcceptInvitation),
    at("/sign-up", SignUp),
    welcome,
    at("/no-organization", NoOrganization),
    at("/two-step", SetUpTwoStep),
    shell.addChildren([
      page("/", Apps),
      page("/apps/new", NewApp),
      page("/apps/new/by-hand", NewAppByHand),
      page("/apps/$id", AppDetail),
      page("/apps/$id/repo", LinkRepo),
      page("/apps/$id/edit", EditApp),
      page("/findings", Findings),
      page("/findings/$id", FindingDetail),
      page("/scans/$id", ScanDetail),
      page("/policies", Standards),
      page("/systems", Systems),
      page("/members", Members),
      page("/activity", Activity),
      page("/account", Account),
      page("/organization", Organization),
      page("/security", SecurityPolicy),
      page("/ai-policy", AiPolicy),
    ]),
  ]),
  defaultPreload: "intent",
  defaultErrorComponent: Problem,
  scrollRestoration: true,
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function Problem({ error }: ErrorComponentProps) {
  return (
    <section role="alert" className="card flex flex-col items-start gap-3 p-6">
      <h1>{error instanceof ApiError && error.status === 404 ? "We can't find that" : "That didn't load"}</h1>
      <p>{error instanceof ApiError ? error.message : "Something went wrong. Try again."}</p>
      <a href="/" className="btn">
        Go to apps
      </a>
    </section>
  );
}
function NotFound() {
  return (
    <Door title="We can't find that page">
      <Link to="/">Go to apps</Link>
    </Door>
  );
}
function NoOrganization() {
  const signUp = useQuery(queries.signUp);
  return (
    <Door title="You aren't in an organization">
      <p>
        It may have been deleted, or an admin removed you. Ask an admin to invite you, then open the link they send.
      </p>
      {signUp.data?.open && (
        <Link to="/sign-up" className="btn btn-primary">
          Set up an organization
        </Link>
      )}
      <Link to="/sign-in">Sign in as someone else</Link>
    </Door>
  );
}

const element = document.getElementById("root");
if (element) {
  createRoot(element).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
