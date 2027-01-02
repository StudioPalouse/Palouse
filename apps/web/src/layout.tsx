import type { AppRequest, Role } from "@palouse/schemas";
import { Icon, type IconName, Wordmark } from "@palouse/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { api, currentOrg, modulesOn, queries, queryClient } from "./api.ts";
import { Bell } from "./pages/notifications.tsx";
import { ConfirmCode, TwoStepReminder, TwoStepWarning } from "./pages/two-step.tsx";

export function useMe() {
  const { data } = useSuspenseQuery(queries.me);
  const org = currentOrg.pick(data.organizations);
  if (!org) throw new Error("No organization");
  return { ...data, org };
}

export function useSignOut() {
  const navigate = useNavigate();
  return async () => {
    await api.signOut();
    currentOrg.clear();
    queryClient.clear();
    await navigate({ to: "/sign-in" });
  };
}

const here = { "aria-current": "page" as const };

type Item = {
  to:
    | "/"
    | "/apps"
    | "/requests"
    | "/approvals"
    | "/findings"
    | "/policies"
    | "/release-rules"
    | "/design-systems"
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
  /** A shorter name for the bar on phones. */
  short?: string;
  /** Shown as part of the item above it. */
  part?: true;
};
/** Its own name is too long for the bar on phones. */
const ACCOUNT: Item = { to: "/account", icon: "account", label: "User settings", short: "Account" };
const HOME: Item = { to: "/", icon: "home", label: "Home" };
const FINDINGS: Item = { to: "/findings", icon: "findings", label: "Findings" };
const SYSTEMS: Item = { to: "/systems", icon: "systems", label: "Systems" };
const REQUESTS: Item = { to: "/requests", icon: "requests", label: "Requests" };
const APPROVALS: Item = { to: "/approvals", icon: "approvals", label: "Approvals" };
const ACTIVITY: Item = { to: "/activity", icon: "activity", label: "Activity" };
/** Without modules, Apps is the home page, and the people are the ones who can sign in. */
const apps = (): Item => ({ to: modulesOn() ? "/apps" : "/", icon: "apps", label: "Apps" });
const people = (): Item => ({ to: modulesOn() ? "/people" : "/members", icon: "people", label: "People" });

/** The bar on phones, which has room for six. With a module on, the More page has the rest. */
const barItems = (role: Role): Item[] =>
  modulesOn()
    ? [
        HOME,
        apps(),
        FINDINGS,
        ...(modulesOn("systems") ? [SYSTEMS] : []),
        REQUESTS,
        { to: "/more", icon: "more", label: "More" },
      ]
    : [apps(), FINDINGS, REQUESTS, people(), ...(role === "member" ? [] : [ACTIVITY]), ACCOUNT];

/** Whether a request for an app needs something from this person. */
export const needsYou = (r: AppRequest, role: Role) =>
  !r.app && (r.status === "asked" ? r.isYours : r.status === "waiting" && role !== "member");
/** How many requests do, of either kind. */
function useWaiting() {
  const { org } = useMe();
  const on = modulesOn("ai");
  const { data: ai = [] } = useQuery({ ...queries.aiRequests, enabled: on });
  const { data: apps = [] } = useQuery(queries.requests);
  return ai.filter((r) => r.waitsForYou).length + apps.filter((r) => needsYou(r, org.role)).length;
}
export function useWaitingApprovals() {
  const { data = [] } = useQuery(queries.approvals);
  return data.filter((a) => a.waitsForYou);
}
export function useWaitingWaivers() {
  const { data = [] } = useQuery(queries.waivers);
  return data.filter((w) => w.waitsForYou);
}
export function useWaitingSystems() {
  const { data = [] } = useQuery(queries.systemApprovals);
  return data.filter((a) => a.waitsForYou);
}
const Count = ({ n }: { n: number }) => (
  <>
    <span className="nav-count" aria-hidden="true">
      {n > 99 ? "99+" : n}
    </span>
    <span className="sr-only">{n} waiting for you</span>
  </>
);

/** What's in the menu, by area. An item shows when its module is on, and an area when it has an item. */
const areas = (role: Role): { label: string; items: Item[] }[] => {
  const when = (on: boolean, item: Item) => (on ? [item] : []);
  const any = modulesOn();
  return [
    { label: "Home", items: when(any, HOME) },
    {
      label: "Review",
      items: [
        REQUESTS,
        APPROVALS,
        ...when(modulesOn("incidents"), { to: "/incidents", icon: "incidents", label: "Incidents" }),
        ...when(role !== "member", ACTIVITY),
      ],
    },
    {
      label: "Build",
      items: [
        apps(),
        FINDINGS,
        { to: "/policies", icon: "policies", label: "Policies" } as const,
        { to: "/release-rules", icon: "rules", label: "Release rules" } as const,
        { to: "/design-systems", icon: "design", label: "Design systems" } as const,
      ],
    },
    {
      label: "Manage",
      items: [
        ...when(modulesOn("systems"), SYSTEMS),
        ...when(modulesOn("ai"), {
          to: "/ai-tools",
          icon: "ai-tools",
          label: "AI tools",
          ...(modulesOn("systems") ? { part: true } : {}),
        }),
        ...when(modulesOn("artifacts"), { to: "/artifacts", icon: "artifacts", label: "Artifacts" }),
        ...when(modulesOn("services"), { to: "/services", icon: "services", label: "Services" }),
        ...when(modulesOn("vendors"), { to: "/vendors", icon: "vendors", label: "Vendors" }),
        ...when(modulesOn("use_cases"), { to: "/use-cases", icon: "use-cases", label: "Use cases" }),
      ],
    },
    {
      label: "Organization",
      items: [
        ...when(any, { to: "/teams", icon: "teams", label: "Teams" }),
        people(),
        { to: "/organization", icon: "settings", label: "Settings" } as const,
      ],
    },
  ].filter((a) => a.items.length > 0);
};
/** What the phone bar has no room for, under the same headings. */
export const moreGroups = (role: Role) => {
  const inBar = new Set(barItems(role).map((i) => i.to));
  return [...areas(role), { label: "You", items: [ACCOUNT] }]
    .map((g) => ({ ...g, items: g.items.filter((i) => !inBar.has(i.to)) }))
    .filter((g) => g.items.length > 0);
};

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
    className={item.part && !tip ? "nav nav-part" : "nav"}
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

/** The areas someone closed, by name. Kept in this browser too. Only the full menu closes them, never the icons. */
const CLOSED_KEY = "palouse-menu-closed";
function useClosedAreas() {
  const [closed, setClosed] = useState<string[]>(() => {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
      return Array.isArray(kept) ? kept.filter((k) => typeof k === "string") : [];
    } catch {
      return [];
    }
  });
  const toggle = (label: string) => {
    const next = closed.includes(label) ? closed.filter((c) => c !== label) : [...closed, label];
    localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
    setClosed(next);
  };
  return { closed, toggle };
}

/** One part of the menu, under its name and a line. A closed one still shows the page you're on and what waits. */
function MenuArea({
  label,
  small,
  closed,
  onToggle,
  hidden,
  children,
}: {
  label: string;
  small: boolean;
  closed: boolean;
  onToggle: () => void;
  /** How many things wait for this person in the items that a closed area hides. */
  hidden: number;
  children: ReactNode;
}) {
  const id = `menu-${label.toLowerCase()}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
    <div role="group" aria-label={label} className="flex flex-col gap-0.5">
      {label !== "Home" &&
        (small ? (
          <div className="nav-group" />
        ) : (
          <button
            type="button"
            className="nav-group small"
            aria-expanded={!closed}
            aria-controls={id}
            onClick={onToggle}
          >
            {label}
            <span className="nav-line" />
            {hidden > 0 && <Count n={hidden} />}
            <span className={closed ? "-rotate-90" : ""}>
              <Icon name="down" size={12} />
            </span>
          </button>
        ))}
      <div id={id} className="flex flex-col gap-0.5">
        {children}
      </div>
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .flatMap((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? [])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";
/** One button for each organization, left of the menu. Only for people in more than one, and not on phones. */
function OrganizationRail() {
  const { org, organizations } = useMe();
  if (organizations.length < 2) return null;
  return (
    <nav
      aria-label="Organizations"
      className="night sticky top-0 hidden h-dvh w-[60px] shrink-0 flex-col items-center gap-2 overflow-y-auto border-r py-5 lg:flex"
    >
      {organizations.map((o) => (
        // A new page, so nothing from the other organization stays on screen.
        <a
          key={o.id}
          href={`/${o.slug}`}
          className="nav-org"
          title={o.name}
          aria-label={o.name}
          {...(o.id === org.id ? { "aria-current": "true" as const } : {})}
        >
          {initials(o.name)}
        </a>
      ))}
    </nav>
  );
}

export function Shell() {
  const { small, toggle } = useSidebar();
  const { closed, toggle: toggleArea } = useClosedAreas();
  const signOut = useSignOut();
  const { user, org } = useMe();
  const path = useLocation({ select: (l) => l.pathname });
  const waiting = useWaiting();
  const toApprove = useWaitingApprovals().length + useWaitingWaivers().length + useWaitingSystems().length;
  /** On phones, Approvals is on the last page of the bar. */
  const badge = (to: string) => (to === "/requests" ? waiting : to === "/approvals" ? toApprove : 0);
  const inMore = path === "/more" || moreGroups(org.role).some((g) => g.items.some((i) => path.startsWith(i.to)));
  /** Pages that belong to an item, though their address doesn't start with its own. */
  const under = (to: string) => {
    if (path.startsWith("/apps/requests/")) return to === "/requests";
    if (/^\/(apps|scans)\//.test(path)) return to === apps().to;
    if (path === "/packages") return to === "/findings";
    if (path === "/members") return to === people().to;
    return /^\/(security|ai-policy|council|import)$/.test(path) && to === "/organization";
  };
  const onPage = ({ to }: Item) =>
    under(to) || path === to || (to !== "/" && to !== "/apps" && path.startsWith(`${to}/`));
  const areasShown = areas(org.role);
  const bar = barItems(org.role);
  /** Without modules there's no More page, and the account page links to what isn't in the bar. */
  const last = modulesOn() ? "/more" : "/account";
  const currentInBar = (to: string) => {
    const shown = bar.some((i) => under(i.to) || (i.to !== "/" && path.startsWith(i.to)));
    const elsewhere = modulesOn()
      ? inMore || under("/organization") || under("/people")
      : /^\/(policies|release-rules|design-systems|approvals|organization)/.test(path) || under("/organization");
    return under(to) || (to === last && !shown && elsewhere) ? here : {};
  };
  return (
    <>
      <a href="#main" className="btn sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50">
        Skip to content
      </a>
      <div className="flex min-h-dvh">
        <OrganizationRail />
        <nav
          aria-label="Main"
          id="sidebar"
          className={`night sticky top-0 hidden h-dvh shrink-0 flex-col border-r py-5 lg:flex ${small ? "sidebar-small w-[64px] px-[11px]" : "w-[224px] px-3"}`}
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
          {/* Only this part scrolls, so User settings and Sign out are always in sight. */}
          <div
            className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${small ? "-mx-[11px] px-[11px]" : "-mx-3 px-3"}`}
          >
            {areasShown.map((a) => {
              // Icons have no names to open an area by, so the small menu shows them all.
              const isClosed = !small && closed.includes(a.label);
              const shown = isClosed ? a.items.filter(onPage) : a.items;
              const hidden = a.items.reduce((sum, i) => sum + (shown.includes(i) ? 0 : badge(i.to)), 0);
              return (
                <MenuArea
                  key={a.label}
                  label={a.label}
                  small={small}
                  closed={isClosed}
                  onToggle={() => toggleArea(a.label)}
                  hidden={hidden}
                >
                  {shown.map((item) => (
                    <NavLink key={item.to} item={item} current={under(item.to)} waiting={badge(item.to)} tip={small} />
                  ))}
                </MenuArea>
              );
            })}
          </div>
          <div className="flex flex-col gap-0.5 border-t border-(--nightLine) pt-3">
            <NavLink item={ACCOUNT} tip={small} />
            <button type="button" className="nav" title={small ? "Sign out" : undefined} onClick={signOut}>
              <Icon name="sign-out" />
              <span className="nav-label">Sign out</span>
            </button>
            {!small && (
              <div className="small px-3 pt-1.5 pb-1">
                <div className="[overflow-wrap:anywhere]">{org.name}</div>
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
            {item.short ?? item.label}
            {badge(item.to === last ? "/approvals" : item.to) > 0 && (
              <Count n={badge(item.to === last ? "/approvals" : item.to)} />
            )}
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
