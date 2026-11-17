import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { signOut } from "./api.ts";
import { AccountsView, InboxView, InterestView, JobsView } from "./views.tsx";
import "./styles.css";

// reply-guy's dashboard: a single-page app on the worker's own origin. Four views over the same
// commands MCP and scripts use; signed in by Better Auth's session cookie.

function Layout() {
  return (
    <div className="app">
      <nav>
        <span className="brand">reply-guy</span>
        <Link to="/inbox">Inbox</Link>
        <Link to="/accounts">Accounts</Link>
        <Link to="/interest">Interest</Link>
        <Link to="/jobs">Jobs</Link>
        <button type="button" className="link" onClick={() => void signOut()}>
          Sign out
        </button>
      </nav>
      <main>
        <Outlet />
      </main>
    </div>
  );
}

const root = createRootRoute({ component: Layout });
const routeTree = root.addChildren([
  // The inbox is the home: / goes there.
  createRoute({
    getParentRoute: () => root,
    path: "/",
    beforeLoad: () => {
      throw redirect({ to: "/inbox", replace: true });
    },
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/inbox",
    component: InboxView,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/accounts",
    component: AccountsView,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/interest",
    component: InterestView,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/jobs",
    component: JobsView,
  }),
]);
const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const queries = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

const el = document.getElementById("root");
if (el)
  createRoot(el).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
