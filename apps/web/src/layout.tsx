import { Horizon, Icon, type IconName } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { currentOrg, queries } from "./api.ts";
import { ConfirmCode } from "./pages/two-step.tsx";

export function useMe() {
  const { data } = useSuspenseQuery(queries.me);
  const org = data.organizations.find((o) => o.id === currentOrg.get()) ?? data.organizations[0];
  if (!org) throw new Error("No organization");
  return { ...data, org };
}

export function Shell() {
  const { user, org } = useMe();
  const inApps = useLocation({ select: (l) => /^\/(apps|scans)\//.test(l.pathname) });
  /** App and scan pages belong to Apps, though their address doesn't start with its "/". */
  const current = (to: string) => (to === "/" && inApps ? { "aria-current": "page" as const } : {});
  const items: {
    to: "/" | "/findings" | "/systems" | "/members" | "/activity" | "/account";
    icon: IconName;
    label: string;
  }[] = [
    { to: "/", icon: "apps", label: "Apps" },
    { to: "/findings", icon: "findings", label: "Findings" },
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
            <Link key={item.to} to={item.to} className="nav" {...current(item.to)}>
              <Icon name={item.icon} />
              {item.label}
            </Link>
          ))}
          <div className="mt-auto px-3 pt-4 pb-1">
            <div className="font-medium">{org.name}</div>
            <div className="small">
              {user.name}, {org.role}
            </div>
          </div>
        </nav>
        <main id="main" className="flex min-w-0 flex-1 flex-col gap-4">
          <Outlet />
        </main>
        <ConfirmCode />
      </div>
      <nav
        aria-label="Main"
        className="glass fixed right-3 bottom-[max(14px,env(safe-area-inset-bottom))] left-3 z-10 flex gap-0.5 p-[5px] lg:hidden"
      >
        {items.map((item) => (
          <Link key={item.to} to={item.to} className="tab" {...current(item.to)}>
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
    <header className="glass flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
      <div className="min-w-0 flex-[1_1_240px]">
        {back}
        <h1 className="[overflow-wrap:anywhere]">{title}</h1>
        <p>{sub}</p>
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </header>
  );
}

/** The sign-in, invitation and password pages. */
export function Door({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <Horizon />
      <main className="relative mx-auto flex min-h-dvh max-w-[420px] flex-col justify-center gap-5 p-4">
        <div className="flex items-center gap-2.5 px-1 text-[19px] font-semibold tracking-tight">
          <img src="/icon.svg" alt="" width="34" height="34" />
          Palouse
        </div>
        <div className="card flex flex-col gap-4 p-6">
          <h1>{title}</h1>
          {children}
        </div>
      </main>
    </>
  );
}
