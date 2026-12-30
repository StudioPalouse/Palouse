import type { AppRequest, Role } from "@palouse/schemas";
import { Icon, type IconName, Wordmark } from "@palouse/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useLocation } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { currentOrg, modulesOn, queries } from "./api.ts";
import { Bell } from "./pages/notifications.tsx";
import { SwitchOrganization } from "./pages/organization.tsx";
import { ConfirmCode, TwoStepReminder, TwoStepWarning } from "./pages/two-step.tsx";

export function useMe() {
  const { data } = useSuspenseQuery(queries.me);
  const org = currentOrg.pick(data.organizations);
  if (!org) throw new Error("No organization");
  return { ...data, org };
}

const here = { "aria-current": "page" as const };

type Item = {
  to:
    | "/"
    | "/apps"
    | "/requests"
    | "/findings"
    | "/policies"
    | "/systems"
    | "/services"
    | "/vendors"
    | "/use-cases"
    | "/artifacts"
    | "/incidents"
    | "/ai-tools"
    | "/people"
    | "/teams"
    | "/members"
    | "/activity"
    | "/account"
    | "/organization"
    | "/more";
  icon: IconName;
  label: string;
  /** Left out of the bar on phones, which only has room for six. The account page links to it there. */
  wideOnly?: true;
};
const ACCOUNT: Item = { to: "/account", icon: "account", label: "Account" };
/** The first items in the phone bar when a module is on. The More page has the rest. */
const MAIN: Item[] = [
  { to: "/", icon: "home", label: "Overview" },
  { to: "/apps", icon: "apps", label: "Apps" },
  { to: "/findings", icon: "findings", label: "Findings" },
  { to: "/systems", icon: "systems", label: "Systems" },
];
const [OVERVIEW, APPS, FINDINGS, SYSTEMS] = MAIN as [Item, Item, Item, Item];

/** In the phone bar as well when AI governance is on. Otherwise requests for apps are on the Apps page. */
const REQUESTS: Item = { to: "/requests", icon: "requests", label: "Requests" };
const inBar = () => (modulesOn("ai") ? [...MAIN, REQUESTS] : MAIN);

/** Whether a request for an app needs something from this person. */
export const needsYou = (r: AppRequest, role: Role) =>
  !r.app && (r.status === "asked" ? r.isYours : r.status === "waiting" && role !== "member");
/** How many requests do, of either kind. */
function useWaiting() {
  const { org } = useMe();
  const on = modulesOn("ai");
  const { data: ai = [] } = useQuery({ ...queries.aiRequests, enabled: on });
  const { data: apps = [] } = useQuery({ ...queries.requests, enabled: on });
  return on ? ai.filter((r) => r.waitsForYou).length + apps.filter((r) => needsYou(r, org.role)).length : 0;
}
const Count = ({ n }: { n: number }) => (
  <>
    <span className="nav-count" aria-hidden="true">
      {n > 99 ? "99+" : n}
    </span>
    <span className="sr-only">{n} waiting for you</span>
  </>
);

/** The sidebar when a module is on. */
const sidebarGroups = (role: Role): { label: string; items: Item[] }[] => [
  { label: "Overview", items: [OVERVIEW, ...(modulesOn("ai") ? [REQUESTS] : [])] },
  { label: "Development", items: [APPS, FINDINGS, { to: "/policies", icon: "policies", label: "Policies" }] },
  {
    label: "Catalog",
    items: [
      SYSTEMS,
      ...(modulesOn("services") ? [{ to: "/services", icon: "services", label: "Services" } as const] : []),
      ...(modulesOn("vendors") ? [{ to: "/vendors", icon: "vendors", label: "Vendors" } as const] : []),
      ...(modulesOn("use_cases") ? [{ to: "/use-cases", icon: "use-cases", label: "Use cases" } as const] : []),
      ...(modulesOn("artifacts") ? [{ to: "/artifacts", icon: "artifacts", label: "Artifacts" } as const] : []),
      ...(modulesOn("incidents") ? [{ to: "/incidents", icon: "incidents", label: "Incidents" } as const] : []),
      ...(modulesOn("ai") ? [{ to: "/ai-tools", icon: "ai-tools", label: "AI tools" } as const] : []),
    ],
  },
  {
    label: "Organization",
    items: [
      { to: "/people", icon: "people", label: "People" },
      { to: "/teams", icon: "teams", label: "Teams" },
      { to: "/members", icon: "members", label: "Members" },
      ...(role === "member" ? [] : [{ to: "/activity", icon: "activity", label: "Activity" } as const]),
    ],
  },
];
/** What the phone bar has no room for, under the same headings. */
export const moreGroups = (role: Role) =>
  [
    ...sidebarGroups(role).map((g) => ({ ...g, items: g.items.filter((i) => !inBar().includes(i)) })),
    {
      label: "You",
      items: [ACCOUNT, { to: "/organization", icon: "members", label: "Organization settings" } as Item],
    },
  ].filter((g) => g.items.length > 0);

/** Requests for apps live under "/apps", so that link can't claim everything below it. */
const exact = (to: string) => (to === "/apps" ? { activeOptions: { exact: true } } : {});
/** `tip` shows the name on hover, for when the sidebar only has room for icons. */
const NavLink = ({
  item,
  current,
  waiting = 0,
  tip,
}: {
  item: Item;
  current?: boolean;
  waiting?: number;
  tip: boolean;
}) => (
  <Link
    to={item.to}
    className="nav"
    title={tip ? item.label : undefined}
    {...exact(item.to)}
    {...(current ? here : {})}
  >
    <Icon name={item.icon} />
    <span className="nav-label">{item.label}</span>
    {waiting > 0 && <Count n={waiting} />}
  </Link>
);

/** Kept in this browser, because it depends on the screen more than on the person. */
const SIDEBAR_KEY = "palouse-sidebar";
function useSidebar() {
  const [small, setSmall] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "small");
  const toggle = () => {
    localStorage.setItem(SIDEBAR_KEY, small ? "full" : "small");
    setSmall(!small);
  };
  return { small, toggle };
}

export function Shell() {
  const { small, toggle } = useSidebar();
  const { user, org, organizations } = useMe();
  const path = useLocation({ select: (l) => l.pathname });
  const waiting = useWaiting();
  const inRequests = modulesOn("ai") && path.startsWith("/apps/requests/");
  const inApps = !inRequests && /^\/(apps|scans)\//.test(path);
  const inFindings = path === "/packages";
  const inOrganization = /^\/(organization|security|ai-policy|council)$/.test(path);
  /** App and scan pages belong to Apps, though their address doesn't start with its "/". */
  const current = (to: string) =>
    (to === "/" && inApps) || (to === "/findings" && inFindings) || (to === "/account" && inOrganization) ? here : {};
  const on = modulesOn();
  const items: Item[] = [
    { to: "/", icon: "apps", label: "Apps" },
    { to: "/findings", icon: "findings", label: "Findings" },
    { to: "/policies", icon: "policies", label: "Policies", wideOnly: true },
    { to: "/systems", icon: "systems", label: "Systems" },
    { to: "/members", icon: "members", label: "Members" },
    ...(org.role === "member" ? [] : [{ to: "/activity", icon: "activity", label: "Activity" } as const]),
    ACCOUNT,
  ];
  const groups = moreGroups(org.role);
  const inMore = path === "/more" || groups.some((g) => g.items.some((i) => path.startsWith(i.to)));
  const bar: Item[] = on
    ? [...inBar(), { to: "/more", icon: "more", label: "More" }]
    : items.filter((item) => !item.wideOnly);
  /** With modules on, scan pages belong to Apps, and whatever isn't in the bar belongs to More. */
  const currentInBar = (to: string) =>
    on
      ? (to === "/apps" && inApps) ||
        (to === "/findings" && inFindings) ||
        (to === "/requests" && inRequests) ||
        (to === "/more" && (inMore || inOrganization))
        ? here
        : {}
      : to === "/account" && path === "/policies"
        ? here
        : current(to);
  return (
    <>
      <a href="#main" className="btn sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50">
        Skip to content
      </a>
      <div className="flex min-h-dvh">
        <nav
          aria-label="Main"
          id="sidebar"
          className={`night sticky top-0 hidden h-dvh shrink-0 flex-col gap-0.5 overflow-y-auto border-r py-5 lg:flex ${small ? "sidebar-small w-[64px] px-[11px]" : "w-[224px] px-3"}`}
        >
          <div className={`flex items-center pb-3.5 ${small ? "flex-col gap-3" : "gap-2.5 pl-2.5"}`}>
            <img src="/icon.svg" alt="" width="30" height="30" />
            <span className="nav-label">
              <Wordmark />
            </span>
            <button
              type="button"
              className={`nav justify-center p-0! w-[40px] ${small ? "" : "ml-auto"}`}
              aria-expanded={!small}
              aria-controls="sidebar"
              aria-label="Full menu"
              title={small ? "Expand menu" : "Collapse menu"}
              onClick={toggle}
            >
              <Icon name="sidebar" size={18} />
            </button>
          </div>
          {on
            ? sidebarGroups(org.role).map((g) => (
                // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
                <div key={g.label} role="group" aria-label={g.label} className="flex flex-col gap-0.5">
                  {g.label !== "Overview" && (
                    <p className="nav-group small text-(--onNightMuted)" aria-hidden="true">
                      <span className="nav-label">{g.label}</span>
                    </p>
                  )}
                  {g.items.map((item) => (
                    <NavLink
                      key={item.to}
                      item={item}
                      current={(item.to === "/apps" && inApps) || (item.to === "/requests" && inRequests)}
                      waiting={item.to === "/requests" ? waiting : 0}
                      tip={small}
                    />
                  ))}
                </div>
              ))
            : items.map((item) => (
                <NavLink key={item.to} item={item} current={item.to === "/" && inApps} tip={small} />
              ))}
          <div className="mt-auto flex flex-col gap-2 pt-4">
            {organizations.length > 1 && !small && (
              <div className="px-1">
                <SwitchOrganization />
              </div>
            )}
            {on && <NavLink item={ACCOUNT} tip={small} />}
            <Link
              to="/organization"
              className={small ? "nav" : "nav flex-col items-start! gap-0! py-2"}
              title={small ? `${org.name}, organization settings` : undefined}
              {...(inOrganization ? here : {})}
            >
              {small && <Icon name="settings" />}
              <span className="nav-label [overflow-wrap:anywhere]">{org.name}</span>
              <span className="nav-label small font-normal">Organization settings</span>
            </Link>
            {!small && (
              <div className="small px-3 pb-1">
                {user.name}, {org.role}
              </div>
            )}
          </div>
        </nav>
        <main id="main" className="flex min-w-0 flex-1 flex-col gap-4 p-4 pb-28 lg:px-8 lg:py-7">
          <TwoStepReminder />
          <TwoStepWarning />
          <Outlet />
        </main>
        <ConfirmCode />
      </div>
      <nav
        aria-label="Main"
        className="night fixed inset-x-0 bottom-0 z-10 flex gap-0.5 border-t p-[5px] pb-[max(5px,env(safe-area-inset-bottom))] lg:hidden"
      >
        {bar.map((item) => (
          <Link key={item.to} to={item.to} className="tab" {...exact(item.to)} {...currentInBar(item.to)}>
            <Icon name={item.icon} size={18} />
            {item.label}
            {item.to === "/requests" && waiting > 0 && <Count n={waiting} />}
          </Link>
        ))}
      </nav>
    </>
  );
}

export function Back({ children, ...link }: LinkProps & { children: string }) {
  return (
    <Link {...link} className="small inline-flex min-h-6 items-center gap-1 [overflow-wrap:anywhere]">
      <Icon name="back" size={13} />
      {children}
    </Link>
  );
}

export function PageHeader({
  title,
  sub,
  back,
  children,
}: {
  title: string;
  sub: ReactNode;
  /** Where this page belongs. */
  back?: ReactNode;
  children?: ReactNode;
}) {
  const header = useRef<HTMLElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  // How far the buttons reach from the right edge, so a search box under them can be just as wide.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      const from = actions.current?.getBoundingClientRect().left;
      const to = header.current?.getBoundingClientRect().right;
      if (from !== undefined && to !== undefined) root.style.setProperty("--page-actions", `${to - from}px`);
    };
    const watch = new ResizeObserver(measure);
    for (const el of [header.current, actions.current]) if (el) watch.observe(el);
    measure();
    return () => {
      watch.disconnect();
      root.style.removeProperty("--page-actions");
    };
  }, []);
  return (
    <header ref={header} className="flex flex-wrap items-center gap-x-4 gap-y-3 pb-1">
      <div className="min-w-0 flex-[1_1_180px]">
        {back}
        <h1 className="[overflow-wrap:anywhere]">{title}</h1>
        <p>{sub}</p>
      </div>
      <div className="flex gap-2 self-start lg:order-last lg:self-center">
        {modulesOn() && (
          <Link to="/search" className="btn bell" aria-label="Search">
            <Icon name="search" size={18} />
          </Link>
        )}
        <Bell />
      </div>
      {children && (
        <div ref={actions} className="flex flex-wrap gap-2 max-lg:basis-full">
          {children}
        </div>
      )}
    </header>
  );
}

/** The name beside the logo. The admin portal has its own, so nobody mistakes one for the other. */
export const Brand = createContext("Palouse");

/** The pages outside the app: signing in and up, invitations and passwords. */
export function Door({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const brand = useContext(Brand);
  return (
    <main
      className={`mx-auto flex min-h-dvh flex-col justify-center gap-5 p-4 ${wide ? "max-w-[720px]" : "max-w-[420px]"}`}
    >
      <div className="flex items-center gap-2.5 px-1 text-[19px] font-semibold tracking-tight">
        <img src="/icon.svg" alt="" width="34" height="34" />
        {brand === "Palouse" ? <Wordmark /> : brand}
      </div>
      <div className="card flex flex-col gap-4 p-6">
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}
