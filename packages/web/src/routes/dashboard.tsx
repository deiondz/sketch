import { SketchShell } from "@/components/sketch/shell";
import { api } from "@/lib/api";
import { ChatsStoreProvider, useChatsStore } from "@/lib/chats-store";
import { NAV_F } from "@/lib/nav-variants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, createRoute, redirect, useNavigate, useRouteContext } from "@tanstack/react-router";
import { redirectToManagedLogin } from "./managed-redirect";
import { rootRoute } from "./root";

export interface AuthContext {
  role?: "admin" | "member";
  email?: string;
  userId?: string;
  name?: string;
  displayName: string;
  displayIdentifier: string;
}

/**
 * Auth guard: checks setup status first, then session.
 * If setup not complete → /onboarding.
 * If not authenticated → /login.
 */
async function checkAuth(): Promise<{ auth: AuthContext }> {
  const status = await api.setup.status();
  if (!status.completed) {
    throw redirect({ to: "/onboarding" });
  }

  const session = await api.auth.session();
  if (!session.authenticated) {
    if (status.managedUrl) {
      redirectToManagedLogin(status.managedUrl);
    }
    throw redirect({ to: "/login" });
  }

  return {
    auth: {
      role: session.role,
      email: session.email,
      userId: session.userId,
      name: session.name,
      displayName: session.name ?? "User",
      displayIdentifier: session.email ?? session.name ?? "User",
    },
  };
}

export function useDashboardAuth(): AuthContext {
  const { auth } = useRouteContext({ from: dashboardRoute.id }) as { auth: AuthContext };
  return auth;
}

export const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "dashboard",
  beforeLoad: async () => {
    return await checkAuth();
  },
  component: DashboardLayout,
});

function DashboardLayout() {
  return (
    <ChatsStoreProvider>
      <DashboardShell />
    </ChatsStoreProvider>
  );
}

/**
 * Credits content is placeholder demo data for the sidebar account zone — the
 * chrome is faithful to the design, but the value is not yet wired to a real API.
 */
const DEMO_CREDITS = { count: 1240, total: 2000, renewsAt: "Renews May 21" } as const;

function DashboardShell() {
  const auth = useDashboardAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { recents } = useChatsStore();

  const { data: identity } = useQuery({
    queryKey: ["settings", "identity"],
    queryFn: () => api.settings.identity(),
  });

  const { data: setupStatus } = useQuery({
    queryKey: ["setup", "status"],
    queryFn: () => api.setup.status(),
  });

  const logoutMutation = useMutation({
    mutationFn: () => api.auth.logout(),
    onSuccess: () => {
      queryClient.clear();
      navigate({ to: "/login" });
    },
  });

  const managedUrl = setupStatus?.managedUrl;
  const openManaged = managedUrl ? () => window.open(managedUrl, "_blank", "noopener,noreferrer") : undefined;

  return (
    <SketchShell
      nav={NAV_F}
      orgName={identity?.orgName ?? identity?.botName ?? "Sketch"}
      recents={recents.slice(0, 6)}
      onNewChat={() => navigate({ to: "/chat" })}
      profile={{
        name: auth.displayName,
        identifier: auth.displayIdentifier,
        isAdmin: auth.role === "admin",
        onSettings: () => navigate({ to: "/settings" }),
        onUsage: () => navigate({ to: "/usage" }),
        onPricing: openManaged,
        onSignOut: () => logoutMutation.mutate(),
      }}
      credits={{ ...DEMO_CREDITS, onClick: openManaged }}
    >
      <Outlet />
    </SketchShell>
  );
}
