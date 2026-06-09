import { createRouter } from "@tanstack/react-router";
import { agentRoleRoute, agentsRoute, projectDetailRoute } from "./routes/agents";
import { channelsRoute } from "./routes/channels";
import { chatIndexRoute, chatRoute } from "./routes/chat";
import { chatDetailRoute, chatsRoute } from "./routes/chats";
import { connectionsCallbackRoute, connectionsRoute } from "./routes/connections";
import { dashboardRoute } from "./routes/dashboard";
import { filesRoute } from "./routes/files";
import { homeRoute } from "./routes/home";
import { indexRoute } from "./routes/index";
import { loginRoute } from "./routes/login";
import { onboardingRoute } from "./routes/onboarding";
import { projectsDetailRoute, projectsRoute } from "./routes/projects";
import { reviewEntitiesRoute } from "./routes/review-entities";
import { rootRoute } from "./routes/root";
import { scheduledTasksRoute } from "./routes/scheduled-tasks";
import { settingsRoute } from "./routes/settings";
import { skillsRoute } from "./routes/skills";
import { teamRoute } from "./routes/team";
import { usageRoute } from "./routes/usage";

const routeTree = rootRoute.addChildren([
  loginRoute,
  onboardingRoute,
  indexRoute,
  dashboardRoute.addChildren([
    homeRoute,
    chatIndexRoute,
    chatRoute,
    chatsRoute,
    chatDetailRoute,
    agentsRoute,
    agentRoleRoute,
    projectDetailRoute,
    projectsRoute,
    projectsDetailRoute,
    channelsRoute,
    teamRoute,
    scheduledTasksRoute,
    skillsRoute,
    filesRoute,
    reviewEntitiesRoute,
    connectionsRoute.addChildren([connectionsCallbackRoute]),
    usageRoute,
    settingsRoute,
  ]),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
