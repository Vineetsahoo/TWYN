import { createBrowserRouter, createHashRouter, Navigate, Outlet, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { AppShell } from "@/app/AppShell";
import { Skeleton } from "@/components/ui/panel";
import { LoginPage } from "@/features/auth/LoginPage";
import { NotFoundPage } from "@/app/NotFoundPage";
import { useAuth } from "@/lib/stores/auth";

function PageLoading() {
  return (
    <div className="grid h-full place-items-center" role="status" aria-label="Loading">
      <Skeleton className="h-1 w-40" />
    </div>
  );
}

/** Waits for the stored session to be checked, then lets signed-in users through. */
function RequireAuth() {
  const { status, init } = useAuth();
  const location = useLocation();
  useEffect(() => {
    if (status === "checking") void init();
  }, [status, init]);
  if (status === "checking") return <PageLoading />;
  if (status === "signed-out") return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}

// The demo build is served from a single static page, so it routes on the hash.
const createRouter = import.meta.env.VITE_DEMO === "1" ? createHashRouter : createBrowserRouter;

export const router = createRouter([
  { path: "/login", element: <LoginPage /> },
  {
    element: <RequireAuth />,
    hydrateFallbackElement: <PageLoading />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, lazy: () => import("@/features/overview/OverviewPage").then((m) => ({ Component: m.OverviewPage })) },
          { path: "incidents", lazy: () => import("@/features/incidents/IncidentsPage").then((m) => ({ Component: m.IncidentsPage })) },
          { path: "incidents/:id", lazy: () => import("@/features/incidents/IncidentDetailPage").then((m) => ({ Component: m.IncidentDetailPage })) },
          { path: "twin", lazy: () => import("@/features/twin/TwinViewPage").then((m) => ({ Component: m.TwinViewPage })) },
          { path: "twin/fidelity", lazy: () => import("@/features/twin/TwinPage").then((m) => ({ Component: m.TwinPage })) },
          { path: "cluster", lazy: () => import("@/features/cluster/ClusterPage").then((m) => ({ Component: m.ClusterPage })) },
          { path: "approvals", lazy: () => import("@/features/approvals/ApprovalsPage").then((m) => ({ Component: m.ApprovalsPage })) },
          { path: "audit", lazy: () => import("@/features/audit/AuditPage").then((m) => ({ Component: m.AuditPage })) },
          { path: "policy", lazy: () => import("@/features/policy/PolicyPage").then((m) => ({ Component: m.PolicyPage })) },
          { path: "users", lazy: () => import("@/features/users/UsersPage").then((m) => ({ Component: m.UsersPage })) },
          { path: "metrics", lazy: () => import("@/features/metrics/MetricsPage").then((m) => ({ Component: m.MetricsPage })) },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
