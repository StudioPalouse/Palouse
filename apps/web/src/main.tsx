// First, before anything that has a schema.
import "@palouse/schemas/no-eval";

import "./styles.css";
import { type Me, type Module, mustSetUpTwoStep } from "@palouse/schemas";
import { Loading } from "@palouse/ui";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
  Link,
  Outlet,
  type ParsedLocation,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { addressOutput, inAddress, withoutOrg } from "./address.ts";
import { ApiError, currentOrg, modulesOn, queries, queryClient } from "./api.ts";
import { Door, Shell } from "./layout.tsx";
import { Account } from "./pages/account.tsx";
import { Activity } from "./pages/activity.tsx";
import { AgentFilesPage } from "./pages/agent-files.tsx";
import { AgentProblem, AllowAgent } from "./pages/agents.tsx";
import { AiRequestPage, EditAiRequest, NewAiRequest, Requests } from "./pages/ai-requests.tsx";
import { AiTools } from "./pages/ai-tools.tsx";
import { EditApp, NewAppByHand } from "./pages/app-form.tsx";
import { ApprovalPage, Approvals } from "./pages/approvals.tsx";
import { AppDetail, Apps } from "./pages/apps.tsx";
import { ArtifactDetail, Artifacts, EditArtifact, NewArtifact } from "./pages/artifacts.tsx";
import { Council } from "./pages/council.tsx";
import { EditDesignSystem } from "./pages/design-system-form.tsx";
import { DesignSystemDetail, DesignSystemOldVersion, DesignSystems, NewDesignSystem } from "./pages/design-systems.tsx";
import { EditPerson, EditTeam, NewPerson, NewTeam, People, PersonPage, TeamPage, Teams } from "./pages/directory.tsx";
import { AcceptInvitation, ForgotPassword, ResetPassword, SignIn } from "./pages/door.tsx";
import { FindingDetail, Findings, ScanDetail } from "./pages/findings.tsx";
import { ImportExport } from "./pages/import.tsx";
import { EditIncident, IncidentDetail, Incidents, NewIncident } from "./pages/incidents.tsx";
import { Organization } from "./pages/organization.tsx";
import { Home, More } from "./pages/overview.tsx";
import { Packages } from "./pages/packages.tsx";
import { Members } from "./pages/people.tsx";
import { AiPolicy, SecurityPolicy } from "./pages/policies.tsx";
import { ReleaseRules, RulesVersion } from "./pages/release-rules.tsx";
import { LinkRepo, NewApp } from "./pages/repo.tsx";
import { EditRequest, NewRequest, RequestDetail } from "./pages/requests.tsx";
import { Search } from "./pages/search.tsx";
import { SignUp } from "./pages/sign-up.tsx";
import { StandardDetail, StandardOldVersion, Suggestion } from "./pages/standard.tsx";
import { EditStandard, EditSuggestion, NewStandard } from "./pages/standard-form.tsx";
import { Standards } from "./pages/standards.tsx";
import { EditSystem, NewService, NewSystem, StarterSystems, SystemDetail } from "./pages/system.tsx";
import { SystemApprovalPage } from "./pages/system-approvals.tsx";
import { Services, Systems } from "./pages/systems.tsx";
import { SetUpTwoStep } from "./pages/two-step.tsx";
import { EditUseCase, NewUseCase, UseCaseDetail, UseCases } from "./pages/use-cases.tsx";
import { EditVendor, NewVendor, VendorDetail, Vendors } from "./pages/vendors.tsx";
import { Welcome } from "./pages/welcome.tsx";

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound });
const at = <P extends string>(path: P, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => root, path, component });

/** Who's signed in and where, sending them to whatever has to happen first. */
async function enter({ location, preload }: { location: ParsedLocation; preload: boolean }) {
  const me = await queryClient.ensureQueryData(queries.me).catch((error) => {
    if (error instanceof ApiError && error.status === 401) throw redirect({ to: "/sign-in" });
    throw error;
  });
  const slug = inAddress(location.publicHref);
  const org = slug ? me.organizations.find((o) => o.slug === slug) : currentOrg.pick(me.organizations);
  if (!me.organizations.length) throw redirect({ to: "/no-organization" });
  if (!org) throw new ApiError(404, "There's no organization at this address, or you aren't in it.");
  // Following a link only looks ahead. Moving there is what counts.
  if (!preload && currentOrg.get() !== org.id) {
    // Requests name the organization that's on screen, and nothing from the last one may stay there.
    currentOrg.set(org.id);
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== queries.me.queryKey[0] });
  }
  if (mustSetUpTwoStep(org, me.user)) throw redirect({ to: "/two-step" });
  return { choosing: org.role === "admin" && !org.onboarded };
}

const shell = createRoute({
  getParentRoute: () => root,
  id: "shell",
  component: Shell,
  errorComponent: (props) => (
    <Door title={problemTitle(props.error)}>
      <ProblemText error={props.error} />
    </Door>
  ),
  beforeLoad: async (going) => {
    if ((await enter(going)).choosing) throw redirect({ to: "/welcome" });
    // Older links and bookmarks don't say which organization they're for. Put it in the address.
    if (!going.preload && !inAddress(going.location.publicHref)) {
      const { pathname, search, hash } = going.location;
      throw redirect({ to: pathname as "/", search, hash, replace: true });
    }
  },
});
const welcome = createRoute({
  getParentRoute: () => root,
  path: "/welcome",
  component: Welcome,
  beforeLoad: async (going) => {
    if (!(await enter(going)).choosing) throw redirect({ to: "/" });
  },
});
type Needs = { queryKey: string[]; queryFn?: unknown };
/** `needs` is read before the page is shown, so the last one stays on screen until the next is ready. */
const page = <P extends string>(
  path: P,
  component: () => React.ReactNode,
  needs: (params: { id: string }) => Needs[] = () => [],
) =>
  createRoute({
    getParentRoute: () => shell,
    path,
    component,
    loader: async ({ params }) => {
      await Promise.all(
        needs(params as { id: string }).map((q) => queryClient.ensureQueryData(q as typeof queries.me)),
      );
    },
  });

/** For pages that belong to a module, or to all of them when none is named. When it's off, they aren't there. */
const inModule =
  (needs: (params: { id: string }) => Needs[] = () => [], module?: Module) =>
  (params: { id: string }) => {
    if (!modulesOn(module)) throw new ApiError(404, "Your organization doesn't use this part of Palouse.");
    return needs(params);
  };

/** Read along with a system, when the module is on. */
const aiOf = (id: string) => (modulesOn("ai") ? [queries.systemAi(id)] : []);

/** For admins, on the home page. */
const checklist = () => {
  const me = queryClient.getQueryData<Me>(queries.me.queryKey);
  return me && currentOrg.pick(me.organizations)?.role === "admin" ? [queries.gettingStarted] : [];
};

const router = createRouter({
  routeTree: root.addChildren([
    at("/sign-in", SignIn),
    at("/oauth/consent", AllowAgent),
    at("/oauth/problem", AgentProblem),
    at("/forgot-password", ForgotPassword),
    at("/reset-password", ResetPassword),
    at("/invite", AcceptInvitation),
    at("/sign-up", SignUp),
    welcome,
    at("/no-organization", NoOrganization),
    at("/two-step", SetUpTwoStep),
    shell.addChildren([
      page("/", Home, () => (modulesOn() ? [queries.overview, ...checklist()] : [queries.apps, queries.requests])),
      page("/apps", Apps, () => {
        // Without modules, Apps is the home page.
        if (!modulesOn()) throw redirect({ to: "/", replace: true });
        return [queries.apps, queries.requests];
      }),
      page("/more", More, inModule()),
      page("/search", Search, inModule()),
      page(
        "/people",
        People,
        inModule(() => [queries.people]),
      ),
      page(
        "/people/new",
        NewPerson,
        inModule(() => [queries.teams]),
      ),
      page(
        "/people/$id",
        PersonPage,
        inModule(({ id }) => [queries.person(id)]),
      ),
      page(
        "/people/$id/edit",
        EditPerson,
        inModule(({ id }) => [queries.person(id), queries.teams]),
      ),
      page(
        "/teams",
        Teams,
        inModule(() => [queries.teams]),
      ),
      page("/teams/new", NewTeam, inModule()),
      page(
        "/teams/$id",
        TeamPage,
        inModule(({ id }) => [queries.team(id)]),
      ),
      page(
        "/teams/$id/edit",
        EditTeam,
        inModule(({ id }) => [queries.team(id)]),
      ),
      page("/apps/requests/new", NewRequest, () => [queries.people, queries.systems]),
      page("/apps/requests/$id", RequestDetail, ({ id }) => [queries.request(id)]),
      page("/apps/requests/$id/edit", EditRequest, ({ id }) => [queries.request(id), queries.people, queries.systems]),
      page("/apps/new", NewApp, () => [queries.connections]),
      page("/apps/new/by-hand", NewAppByHand, () => [queries.people, queries.teams, queries.systems]),
      page("/apps/$id", AppDetail, ({ id }) => [queries.app(id)]),
      page("/apps/$id/repo", LinkRepo, ({ id }) => [queries.app(id), queries.connections]),
      page("/apps/$id/agent-files", AgentFilesPage, ({ id }) => [queries.app(id)]),
      page("/apps/$id/edit", EditApp, ({ id }) => [queries.app(id), queries.people, queries.teams, queries.systems]),
      page("/findings", Findings, () => [queries.apps]),
      page("/packages", Packages),
      page("/findings/$id", FindingDetail, ({ id }) => [queries.finding(id)]),
      page("/scans/$id", ScanDetail, ({ id }) => [queries.scan(id)]),
      page("/policies", Standards, () => [queries.standards, queries.proposals]),
      page("/policies/new", NewStandard),
      page("/policies/$id", StandardDetail, ({ id }) => [queries.standard(id), queries.proposals]),
      page("/policies/$id/edit", EditStandard, ({ id }) => [queries.standard(id)]),
      page("/policies/$id/versions/$version", StandardOldVersion, ({ id }) => [queries.standard(id)]),
      page("/policies/suggestions/$id", Suggestion, ({ id }) => [queries.proposal(id)]),
      page("/policies/suggestions/$id/edit", EditSuggestion, ({ id }) => [queries.proposal(id)]),
      page("/design-systems", DesignSystems, () => [queries.designSystems]),
      page("/design-systems/new", NewDesignSystem),
      page("/design-systems/$id", DesignSystemDetail, ({ id }) => [queries.designSystem(id)]),
      page("/design-systems/$id/edit", EditDesignSystem, ({ id }) => [queries.designSystem(id)]),
      page("/design-systems/$id/versions/$version", DesignSystemOldVersion, ({ id }) => [queries.designSystem(id)]),
      page("/release-rules", ReleaseRules, () => [queries.policy, queries.policyVersions]),
      page("/release-rules/versions/$id", RulesVersion, ({ id }) => [queries.policy, queries.policyVersion(id)]),
      page("/systems", Systems, () => [queries.systems]),
      page(
        "/systems/new",
        NewSystem,
        inModule(() => [queries.starterCatalog]),
      ),
      page(
        "/systems/well-known",
        StarterSystems,
        inModule(() => [queries.starterCatalog]),
      ),
      page(
        "/systems/$id",
        SystemDetail,
        inModule(({ id }) => [queries.system(id), ...aiOf(id)]),
      ),
      page(
        "/systems/$id/edit",
        EditSystem,
        inModule(({ id }) => [queries.system(id), queries.starterCatalog]),
      ),
      page(
        "/services",
        Services,
        inModule(() => [queries.systems], "services"),
      ),
      page(
        "/services/new",
        NewService,
        inModule(() => [queries.starterCatalog], "services"),
      ),
      page(
        "/services/$id",
        SystemDetail,
        inModule(({ id }) => [queries.system(id), ...aiOf(id)], "services"),
      ),
      page(
        "/services/$id/edit",
        EditSystem,
        inModule(({ id }) => [queries.system(id), queries.starterCatalog], "services"),
      ),
      page(
        "/vendors",
        Vendors,
        inModule(() => [queries.vendors], "vendors"),
      ),
      page("/vendors/new", NewVendor, inModule(undefined, "vendors")),
      page(
        "/vendors/$id",
        VendorDetail,
        inModule(({ id }) => [queries.vendor(id)], "vendors"),
      ),
      page(
        "/vendors/$id/edit",
        EditVendor,
        inModule(({ id }) => [queries.vendor(id)], "vendors"),
      ),
      page(
        "/use-cases",
        UseCases,
        inModule(() => [queries.useCases], "use_cases"),
      ),
      page(
        "/use-cases/new",
        NewUseCase,
        inModule(() => [queries.systems, queries.teams], "use_cases"),
      ),
      page(
        "/use-cases/$id",
        UseCaseDetail,
        inModule(({ id }) => [queries.useCase(id)], "use_cases"),
      ),
      page(
        "/use-cases/$id/edit",
        EditUseCase,
        inModule(({ id }) => [queries.useCase(id), queries.systems, queries.teams], "use_cases"),
      ),
      page(
        "/artifacts",
        Artifacts,
        inModule(() => [queries.artifacts], "artifacts"),
      ),
      page(
        "/artifacts/new",
        NewArtifact,
        inModule(() => [queries.systems, queries.people], "artifacts"),
      ),
      page(
        "/artifacts/$id",
        ArtifactDetail,
        inModule(({ id }) => [queries.artifact(id)], "artifacts"),
      ),
      page(
        "/artifacts/$id/edit",
        EditArtifact,
        inModule(({ id }) => [queries.artifact(id), queries.systems, queries.people], "artifacts"),
      ),
      page(
        "/incidents",
        Incidents,
        inModule(() => [queries.incidents], "incidents"),
      ),
      page(
        "/incidents/new",
        NewIncident,
        inModule(() => [...(modulesOn("vendors") ? [queries.vendors] : [])], "incidents"),
      ),
      page(
        "/incidents/$id",
        IncidentDetail,
        inModule(({ id }) => [queries.incident(id)], "incidents"),
      ),
      page(
        "/incidents/$id/edit",
        EditIncident,
        inModule(({ id }) => [queries.incident(id), ...(modulesOn("vendors") ? [queries.vendors] : [])], "incidents"),
      ),
      page("/approvals", Approvals, () => [queries.approvals, queries.waivers, queries.systemApprovals]),
      page("/approvals/systems/$id", SystemApprovalPage, ({ id }) => [queries.systemApproval(id)]),
      page("/approvals/$id", ApprovalPage, ({ id }) => [queries.approval(id)]),
      page("/requests", Requests, () => [...(modulesOn("ai") ? [queries.aiRequests] : []), queries.requests]),
      page(
        "/requests/ai/new",
        NewAiRequest,
        inModule(() => [queries.systems, queries.teams, queries.starterCatalog], "ai"),
      ),
      page(
        "/requests/ai/$id",
        AiRequestPage,
        inModule(({ id }) => [queries.aiRequest(id)], "ai"),
      ),
      page(
        "/requests/ai/$id/edit",
        EditAiRequest,
        inModule(({ id }) => [queries.aiRequest(id), queries.systems, queries.teams, queries.starterCatalog], "ai"),
      ),
      page(
        "/ai-tools",
        AiTools,
        inModule(() => [queries.aiTools], "ai"),
      ),
      page(
        "/council",
        Council,
        inModule(() => [queries.council], "ai"),
      ),
      page("/import", ImportExport, inModule()),
      page("/members", Members, () => [queries.members]),
      page("/activity", Activity),
      page("/account", Account),
      page("/organization", Organization),
      page("/security", SecurityPolicy),
      page("/ai-policy", AiPolicy),
    ]),
  ]),
  rewrite: { input: ({ url }) => withoutOrg(url), output: ({ url }) => addressOutput(url) },
  defaultPreload: "intent",
  // The query cache decides what's fresh.
  defaultPreloadStaleTime: 0,
  // Without one, a page that waits for data blanks everything around it, menu included.
  defaultPendingComponent: Loading,
  defaultErrorComponent: Problem,
  scrollRestoration: true,
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const problemTitle = (error: unknown) =>
  error instanceof ApiError && error.status === 404 ? "We can't find that" : "That didn't load";
function ProblemText({ error }: { error: unknown }) {
  return (
    <>
      <p role="alert">{error instanceof ApiError ? error.message : "Something went wrong. Try again."}</p>
      <a href="/" className="btn">
        Go to the home page
      </a>
    </>
  );
}
function Problem({ error }: ErrorComponentProps) {
  return (
    <section className="card flex flex-col items-start gap-3 p-6">
      <h1>{problemTitle(error)}</h1>
      <ProblemText error={error} />
    </section>
  );
}
function NotFound() {
  return (
    <Door title="We can't find that page">
      <Link to="/">Go to the home page</Link>
    </Door>
  );
}
function NoOrganization() {
  const signUp = useQuery(queries.signUp);
  const me = useQuery({ ...queries.me, retry: false });
  if (me.data?.suspended.length) {
    return (
      <Door title={`${me.data.suspended.join(" and ")} is suspended`}>
        <p>
          Studio Palouse closed it for now, so nobody can open it. Nothing was erased. Ask your admin to contact Palouse
          Support.
        </p>
        <Link to="/sign-in">Sign in as someone else</Link>
      </Door>
    );
  }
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
