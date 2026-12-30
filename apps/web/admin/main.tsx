// First, before anything that has a schema.
import "@palouse/schemas/no-eval";

import "./styles.css";
import { Alert, Loading } from "@palouse/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, redirect } from "@tanstack/react-router";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, queryClient, queries as shared } from "../src/api.ts";
import { Brand, Door } from "../src/layout.tsx";
import { ForgotPassword, ResetPassword, SignIn } from "../src/pages/door.tsx";
import { SetUpTwoStep } from "../src/pages/two-step.tsx";
import { Activity } from "./activity.tsx";
import { Go, Shell } from "./layout.tsx";
import { OrganizationDetail, Organizations } from "./organizations.tsx";
import { Account, Staff } from "./staff.tsx";

/** The admin portal, for the people at Studio Palouse who run the hosted version. */
const problem = (title: string, text: string) => (
  <Door title={title}>
    <Alert>{text}</Alert>
    <a href="/" className="btn">
      Go to organizations
    </a>
  </Door>
);
const root = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <Door title="We can't find that page">
      <Go to="/">Go to organizations</Go>
    </Door>
  ),
});
const shell = createRoute({
  getParentRoute: () => root,
  id: "shell",
  component: Shell,
  beforeLoad: async () => {
    const me = await queryClient.ensureQueryData(shared.me).catch((error) => {
      if (error instanceof ApiError && error.status === 401) throw redirect({ to: "/sign-in" });
      throw error;
    });
    if (!me.user.twoStep) throw redirect({ to: "/two-step" });
  },
});
const door = (path: string, component: () => ReactNode) => createRoute({ getParentRoute: () => root, path, component });
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => shell, path, component });

const router = createRouter({
  routeTree: root.addChildren([
    door("/sign-in", SignIn),
    door("/forgot-password", ForgotPassword),
    door("/reset-password", ResetPassword),
    door("/two-step", SetUpTwoStep),
    shell.addChildren([
      page("/", Organizations),
      page("/organizations/$id", OrganizationDetail),
      page("/activity", Activity),
      page("/staff", Staff),
      page("/account", Account),
    ]),
  ]),
  defaultPendingComponent: Loading,
  defaultErrorComponent: ({ error }) =>
    problem("That didn't load", error instanceof ApiError ? error.message : "Something went wrong. Try again."),
  scrollRestoration: true,
});

const element = document.getElementById("root");
if (element) {
  createRoot(element).render(
    <StrictMode>
      <Brand value="Palouse Admin">
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </Brand>
    </StrictMode>,
  );
}
