import { ProjectDetail } from "@/components/agents/project-detail";
/**
 * Projects — a discovery prototype for treating projects as a first-class
 * destination (the "should this be a tab?" experiment).
 *
 * `/projects` renders the index; `/projects/$projectId` renders the detail (the
 * convergence surface). Both come in two flavours, flipped live by the floating
 * {@link ProjectViewSwitcher}: **classic** (the original dense index + scroll
 * detail) and **streamlined** (the fresh-lens pass — lifecycle-spine index +
 * tabbed detail with a guided wiring flow). The switcher only mounts here.
 *
 * Mock data via React Query — swap `fetchMockProjects` / `fetchMockProject` for
 * `api.projects.*` to wire the backend. See `.planning/agents/.../PROJECTS_FIRST_CLASS.md`.
 */
import { ProjectDetailStreamlined } from "@/components/agents/project-detail-streamlined";
import { ProjectsIndex } from "@/components/agents/projects-index";
import { ProjectsStreamlined } from "@/components/agents/projects-streamlined";
import { ProjectViewSwitcher } from "@/components/project-view-switcher";
import { fetchMockProject, fetchMockProjects } from "@/lib/agents-mock";
import { useProjectView } from "@/lib/project-view";
import { useQuery } from "@tanstack/react-query";
import { Link, createRoute, useParams } from "@tanstack/react-router";
import { dashboardRoute } from "../dashboard";

export const projectsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/projects",
  component: ProjectsPage,
});

export const projectsDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/projects/$projectId",
  component: ProjectDetailPage,
});

function ProjectsPage() {
  const view = useProjectView();
  const query = useQuery({ queryKey: ["projects", "index"], queryFn: fetchMockProjects });
  if (!query.data) return null;
  return (
    <>
      {view === "streamlined" ? <ProjectsStreamlined projects={query.data} /> : <ProjectsIndex projects={query.data} />}
      <ProjectViewSwitcher />
    </>
  );
}

function ProjectDetailPage() {
  const view = useProjectView();
  const { projectId } = useParams({ from: projectsDetailRoute.id });
  const query = useQuery({ queryKey: ["agents", "project", projectId], queryFn: () => fetchMockProject(projectId) });

  if (query.isLoading) return null;
  if (!query.data) {
    return (
      <div className="mx-auto box-content max-w-3xl px-10 py-16 text-center">
        <p className="text-[14px] text-muted-foreground">No such project.</p>
        <Link to="/projects" className="mt-3 inline-block text-[13px] text-foreground underline underline-offset-4">
          Back to all projects
        </Link>
      </div>
    );
  }

  return (
    <>
      {view === "streamlined" ? (
        <ProjectDetailStreamlined data={query.data} backTo="/projects" backLabel="All projects" />
      ) : (
        <ProjectDetail data={query.data} backTo="/projects" backLabel="All projects" />
      )}
      <ProjectViewSwitcher />
    </>
  );
}
