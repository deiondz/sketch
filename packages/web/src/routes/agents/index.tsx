/**
 * Agents — your AI team.
 *
 * `/agents` renders the roster (a showcase of all agents, fleets opening into
 * their instances); `/agents/role/$roleId` renders one agent's detail (Activity ·
 * Config), with `?instance=` selecting a standing fleet instance. Content is mock
 * data through React Query; swap `fetchMockAgentSurface` / `fetchMockRole` for
 * `api.agents.*` to wire the backend. `/agents/$projectId` is the projects
 * exploration's detail and stays as-is.
 */
import { AgentDetail } from "@/components/agents/agent-detail";
import { AgentRoster } from "@/components/agents/agent-roster";
import { ProjectDetail } from "@/components/agents/project-detail";
import { AgentsIcon } from "@/components/sketch/icons";
import { fetchMockAgentSurface, fetchMockProject, fetchMockRole } from "@/lib/agents-mock";
import { useQuery } from "@tanstack/react-query";
import { Link, createRoute, useParams, useSearch } from "@tanstack/react-router";
import { dashboardRoute } from "../dashboard";

export const agentsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/agents",
  component: AgentsPage,
});

export interface AgentRoleSearch {
  /** Which standing instance (fleet) to open directly, e.g. from the roster. */
  instance?: string;
}

function validateAgentRoleSearch(search: Record<string, unknown>): AgentRoleSearch {
  return typeof search.instance === "string" ? { instance: search.instance } : {};
}

export const agentRoleRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/agents/role/$roleId",
  component: AgentRolePage,
  validateSearch: validateAgentRoleSearch,
});

export const projectDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/agents/$projectId",
  component: ProjectDetailPage,
});

function AgentsPage() {
  const surfaceQuery = useQuery({ queryKey: ["agents", "surface"], queryFn: fetchMockAgentSurface });
  if (!surfaceQuery.data) return null;
  return <AgentRoster surface={surfaceQuery.data} />;
}

function AgentRolePage() {
  const { roleId } = useParams({ from: agentRoleRoute.id });
  const { instance } = useSearch({ from: agentRoleRoute.id });
  const roleQuery = useQuery({ queryKey: ["agents", "role", roleId], queryFn: () => fetchMockRole(roleId) });
  const surfaceQuery = useQuery({ queryKey: ["agents", "surface"], queryFn: fetchMockAgentSurface });

  if (roleQuery.isLoading || surfaceQuery.isLoading) return null;
  if (!roleQuery.data || !surfaceQuery.data) return <NotFound label="No such agent." />;

  return <AgentDetail data={roleQuery.data} surface={surfaceQuery.data} instanceId={instance} />;
}

function ProjectDetailPage() {
  const { projectId } = useParams({ from: projectDetailRoute.id });
  const projectQuery = useQuery({
    queryKey: ["agents", "project", projectId],
    queryFn: () => fetchMockProject(projectId),
  });

  if (projectQuery.isLoading) return null;
  if (!projectQuery.data) return <NotFound label="No such project." />;

  return <ProjectDetail data={projectQuery.data} />;
}

function NotFound({ label }: { label: string }) {
  return (
    <div className="mx-auto box-content max-w-3xl px-10 py-16 text-center">
      <AgentsIcon size={28} className="mx-auto text-muted-foreground/60" aria-hidden />
      <p className="mt-3 text-[14px] text-muted-foreground">{label}</p>
      <Link to="/agents" className="mt-3 inline-block text-[13px] text-foreground underline underline-offset-4">
        Back to all agents
      </Link>
    </div>
  );
}
