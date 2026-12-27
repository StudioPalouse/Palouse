import type { Role } from "@palouse/schemas";
import { Icon, type IconName, Wordmark } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useLocation } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext } from "react";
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
    | "/findings"
    | "/policies"
    | "/systems"
    | "/services"
    | "/vendors"
    | "/use-cases"
    | "/artifacts"
    | "/incidents"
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

/** The sidebar when a module is on. */
const sidebarGroups = (role: Role): { label: string; items: Item[] }[] => [
  { label: "Overview", items: [OVERVIEW] },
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
    ...sidebarGroups(role).map((g) => ({ ...g, items: g.items.filter((i) => !MAIN.includes(i)) })),
    {
      label: "You",
      items: [ACCOUNT, { to: "/organization", icon: "members", label: "Organization settings" } as Item],
    },
  ].filter((g) => g.items.length > 0);

const NavLink = ({ item, current }: { item: Item; current?: boolean }) => (
  <Link to={item.to} className="nav" {...(current ? here : {})}>
    <Icon name={item.icon} />
    {item.label}
  </Link>
);

export function Shell() {
  const { user, org, organizations } = useMe();
  const path = useLocation({ select: (l) => l.pathname });
  const inApps = /^\/(apps|scans)\//.test(path);
  const inOrganization = /^\/(organization|security|ai-policy)$/.test(path);
  /** App and scan pages belong to Apps, though their address doesn't start with its "/". */
  const current = (to: string) => ((to === "/" && inApps) || (to === "/account" && inOrganization) ? here : {});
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
    ? [...MAIN, { to: "/more", icon: "more", label: "More" }]
    : items.filter((item) => !item.wideOnly);
  /** With modules on, scan pages belong to Apps, and whatever isn't in the bar belongs to More. */
  const currentInBar = (to: string) =>
    on
      ? (to === "/apps" && inApps) || (to === "/more" && (inMore || inOrganization))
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
          className="night sticky top-0 hidden h-dvh w-[224px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r px-3 py-5 lg:flex"
        >
          <div className="flex items-center gap-2.5 px-2.5 pt-0.5 pb-3.5 text-[19px] font-semibold tracking-tight">
            <img src="/icon.svg" alt="" width="30" height="30" />
            <Wordmark />
          </div>
          {on
            ? sidebarGroups(org.role).map((g) => (
                // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
                <div key={g.label} role="group" aria-label={g.label} className="flex flex-col gap-0.5">
                  {g.label !== "Overview" && (
                    <p className="small px-3 pt-3 pb-1 text-(--onNightMuted)" aria-hidden="true">
                      {g.label}
                    </p>
                  )}
                  {g.items.map((item) => (
                    <NavLink key={item.to} item={item} current={item.to === "/apps" && inApps} />
                  ))}
                </div>
              ))
            : items.map((item) => <NavLink key={item.to} item={item} current={item.to === "/" && inApps} />)}
          <div className="mt-auto flex flex-col gap-2 pt-4">
            {organizations.length > 1 && (
              <div className="px-1">
                <SwitchOrganization />
              </div>
            )}
            {on && <NavLink item={ACCOUNT} />}
            <Link
              to="/organization"
              className="nav flex-col items-start! gap-0! py-2"
              {...(inOrganization ? here : {})}
            >
              <span className="[overflow-wrap:anywhere]">{org.name}</span>
              <span className="small font-normal">Organization settings</span>
            </Link>
            <div className="small px-3 pb-1">
              {user.name}, {org.role}
            </div>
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
          <Link key={item.to} to={item.to} className="tab" {...currentInBar(item.to)}>
            <Icon name={item.icon} size={18} />
            {item.label}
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
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3 pb-1">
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
      {children && <div className="flex flex-wrap gap-2 max-lg:basis-full">{children}</div>}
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
