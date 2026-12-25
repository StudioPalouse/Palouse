import { Horizon, Icon, type IconName } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useLocation } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext } from "react";
import { currentOrg, queries } from "./api.ts";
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

export function Shell() {
  const { user, org, organizations } = useMe();
  const path = useLocation({ select: (l) => l.pathname });
  const inApps = /^\/(apps|scans)\//.test(path);
  const inOrganization = /^\/(organization|security|ai-policy)$/.test(path);
  /** App and scan pages belong to Apps, though their address doesn't start with its "/". */
  const current = (to: string) => ((to === "/" && inApps) || (to === "/account" && inOrganization) ? here : {});
  const items: {
    to: "/" | "/findings" | "/policies" | "/systems" | "/members" | "/activity" | "/account";
    icon: IconName;
    label: string;
    /** Left out of the bar on phones, which only has room for six. The account page links to it there. */
    wideOnly?: true;
  }[] = [
    { to: "/", icon: "apps", label: "Apps" },
    { to: "/findings", icon: "findings", label: "Findings" },
    { to: "/policies", icon: "policies", label: "Policies", wideOnly: true },
    { to: "/systems", icon: "systems", label: "Systems" },
    { to: "/members", icon: "members", label: "Members" },
    ...(org.role === "member" ? [] : [{ to: "/activity", icon: "activity", label: "Activity" } as const]),
    { to: "/account", icon: "account", label: "Account" },
  ];
  return (
    <>
      <Horizon />
      <a href="#main" className="btn sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50">
        Skip to content
      </a>
      <div className="relative flex min-h-dvh gap-5 p-4 pb-28 lg:pb-4">
        <nav
          aria-label="Main"
          className="glass sticky top-4 hidden h-[calc(100dvh-2rem)] w-[216px] shrink-0 flex-col gap-1 px-3 py-4 lg:flex"
        >
          <div className="flex items-center gap-2.5 px-2.5 pt-0.5 pb-3.5 text-[19px] font-semibold tracking-tight">
            <img src="/icon.svg" alt="" width="30" height="30" />
            Palouse
          </div>
          {items.map((item) => (
            <Link key={item.to} to={item.to} className="nav" {...(item.to === "/account" ? {} : current(item.to))}>
              <Icon name={item.icon} />
              {item.label}
            </Link>
          ))}
          <div className="mt-auto flex flex-col gap-2 pt-4">
            {organizations.length > 1 && (
              <div className="px-1">
                <SwitchOrganization />
              </div>
            )}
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
        <main id="main" className="flex min-w-0 flex-1 flex-col gap-4">
          <TwoStepReminder />
          <TwoStepWarning />
          <Outlet />
        </main>
        <ConfirmCode />
      </div>
      <nav
        aria-label="Main"
        className="glass fixed right-3 bottom-[max(14px,env(safe-area-inset-bottom))] left-3 z-10 flex gap-0.5 p-[5px] lg:hidden"
      >
        {items
          .filter((item) => !item.wideOnly)
          .map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="tab"
              {...(item.to === "/account" && path === "/policies" ? here : current(item.to))}
            >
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
    <header className="glass flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
      <div className="min-w-0 flex-[1_1_180px]">
        {back}
        <h1 className="[overflow-wrap:anywhere]">{title}</h1>
        <p>{sub}</p>
      </div>
      <div className="self-start lg:order-last lg:self-center">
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
    <>
      <Horizon />
      <main
        className={`relative mx-auto flex min-h-dvh flex-col justify-center gap-5 p-4 ${wide ? "max-w-[720px]" : "max-w-[420px]"}`}
      >
        <div className="flex items-center gap-2.5 px-1 text-[19px] font-semibold tracking-tight">
          <img src="/icon.svg" alt="" width="34" height="34" />
          {brand}
        </div>
        <div className="card flex flex-col gap-4 p-6">
          <h1>{title}</h1>
          {children}
        </div>
      </main>
    </>
  );
}
