import { Icon, type IconName } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { queries as shared } from "../src/api.ts";
import { ConfirmCode } from "../src/pages/two-step.tsx";

/** A link inside the portal. The router's own types only know the customer app's pages. */
export const Go = Link as unknown as ComponentType<{
  to: string;
  params?: Record<string, string>;
  className?: string;
  "aria-current"?: "page" | undefined;
  children: ReactNode;
}>;

const ITEMS: { to: string; icon: IconName; label: string }[] = [
  { to: "/", icon: "apps", label: "Organizations" },
  { to: "/activity", icon: "activity", label: "Activity" },
  { to: "/staff", icon: "members", label: "Staff" },
  { to: "/account", icon: "account", label: "Account" },
];

export function Shell() {
  const { data } = useSuspenseQuery(shared.me);
  const path = useLocation({ select: (l) => l.pathname });
  const here = (to: string) => (to === "/" && path.startsWith("/organizations/") ? "page" : undefined);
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
            Palouse Admin
          </div>
          {ITEMS.map((item) => (
            <Go key={item.to} to={item.to} className="nav" {...(here(item.to) ? { "aria-current": "page" } : {})}>
              <Icon name={item.icon} />
              {item.label}
            </Go>
          ))}
          <div className="small mt-auto px-3 pb-1 [overflow-wrap:anywhere]">{data.user.email}</div>
        </nav>
        <main id="main" className="flex min-w-0 flex-1 flex-col gap-4 p-4 pb-28 lg:px-8 lg:py-7">
          <Outlet />
        </main>
        <ConfirmCode />
      </div>
      <nav
        aria-label="Main"
        className="night fixed inset-x-0 bottom-0 z-10 flex gap-0.5 border-t p-[5px] pb-[max(5px,env(safe-area-inset-bottom))] lg:hidden"
      >
        {ITEMS.map((item) => (
          <Go key={item.to} to={item.to} className="tab" {...(here(item.to) ? { "aria-current": "page" } : {})}>
            <Icon name={item.icon} size={18} />
            {item.label}
          </Go>
        ))}
      </nav>
    </>
  );
}

export function PageHeader(props: { title: string; sub: ReactNode; back?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3 pb-1">
      <div className="min-w-0 flex-[1_1_180px]">
        {props.back}
        <h1 className="[overflow-wrap:anywhere]">{props.title}</h1>
        <p className="[overflow-wrap:anywhere]">{props.sub}</p>
      </div>
      {props.children && <div className="flex flex-wrap gap-2 max-lg:basis-full">{props.children}</div>}
    </header>
  );
}

/** A titled list on a card. */
export function Section({ title, empty, children }: { title: string; empty?: string | false; children: ReactNode }) {
  return (
    <section className="card overflow-hidden" aria-label={title}>
      <h2 className="px-4 pt-4 pb-3">{title}</h2>
      {empty ? <p className="muted border-t border-(--line) px-4 py-3">{empty}</p> : children}
    </section>
  );
}
