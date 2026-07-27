import { DailyBriefEmptyState } from "@/components/brief/brief-empty-state";
import { DailyBrief } from "@/components/brief/daily-brief";
import { applyReviewOverlayToBriefResponse, applyTaskOverlayToBriefResponse } from "@/components/brief/task-overlay";
import type {
  DailyBriefResponse,
  DailyBriefReviewDecision,
  DailyBriefReviewState,
  TaskChangeProposalDecision,
  TaskEdit,
  TaskStatus,
} from "@/lib/api";
import { ApiRequestError, api } from "@/lib/api";
import { chatPrefillTargetFromPrompt } from "@/lib/chat-target";
import { TabContentContainer } from "@sketch/ui/components/tab-content-container";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { dashboardRoute } from "./dashboard";

export const DAILY_BRIEF_QUERY_KEY = ["daily-brief", "latest"];

export const homeRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/home",
  component: HomePage,
});

export function HomePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const briefQuery = useQuery({
    queryKey: DAILY_BRIEF_QUERY_KEY,
    queryFn: () => api.dailyBriefs.latest(),
    refetchInterval: (query) => (query.state.data?.running ? 3000 : false),
  });
  const generateMutation = useMutation({
    mutationFn: () => api.dailyBriefs.create({ briefDate: briefQuery.data?.briefDate }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.success("Daily Brief generation started");
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Failed to generate Daily Brief");
    },
  });

  const brief = briefQuery.data?.brief ?? null;
  const running = briefQuery.data?.running || generateMutation.isPending;

  const updateTaskStatusMutation = useMutation({
    mutationFn: ({
      taskId,
      status,
      expectedRevision,
    }: {
      taskId: string;
      status: TaskStatus;
      expectedRevision: number;
    }) => api.tasks.updateStatus(taskId, status, expectedRevision),
    onSuccess: ({ task }) => {
      queryClient.setQueryData<DailyBriefResponse>(DAILY_BRIEF_QUERY_KEY, (current) =>
        current ? applyTaskOverlayToBriefResponse(current, task) : current,
      );
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.success("Task status updated");
    },
    onError: async (error) => {
      if (error instanceof ApiRequestError && error.code === "TASK_CHANGED") {
        await queryClient.refetchQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      }
      toast.error(error instanceof Error ? error.message : "Failed to update task status");
    },
  });
  const updateTaskMutation = useMutation({
    mutationFn: ({ taskId, edit }: { taskId: string; edit: TaskEdit }) => api.tasks.update(taskId, edit),
    onSuccess: ({ task }) => {
      queryClient.setQueryData<DailyBriefResponse>(DAILY_BRIEF_QUERY_KEY, (current) =>
        current ? applyTaskOverlayToBriefResponse(current, task) : current,
      );
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.success("Task updated");
    },
    onError: async (error) => {
      if (error instanceof ApiRequestError && error.code === "TASK_CHANGED") {
        await queryClient.refetchQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      }
      toast.error(error instanceof Error ? error.message : "Failed to update task");
    },
  });
  const updatingTaskId = updateTaskStatusMutation.isPending
    ? (updateTaskStatusMutation.variables?.taskId ?? null)
    : updateTaskMutation.isPending
      ? (updateTaskMutation.variables?.taskId ?? null)
      : null;
  const proposalMutation = useMutation({
    mutationFn: ({ proposalId, decision }: { proposalId: string; decision: TaskChangeProposalDecision }) =>
      api.tasks.decideProposal(proposalId, decision),
    onSuccess: ({ task }, variables) => {
      queryClient.setQueryData<DailyBriefResponse>(DAILY_BRIEF_QUERY_KEY, (current) =>
        current ? applyTaskOverlayToBriefResponse(current, task) : current,
      );
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.success(variables.decision === "accept" ? "Suggested changes accepted" : "Kept your task values");
    },
    onError: async (error) => {
      if (
        error instanceof ApiRequestError &&
        (error.code === "PROPOSAL_STALE" ||
          error.code === "PROPOSAL_ALREADY_DECIDED" ||
          error.code === "PROPOSAL_SUPERSEDED")
      ) {
        await queryClient.refetchQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      }
      toast.error(error instanceof Error ? error.message : "Failed to review task suggestion");
    },
  });
  const reviewMutation = useMutation({
    mutationFn: ({
      kind,
      id,
      decision,
    }: {
      kind: DailyBriefReviewState["kind"];
      id: string;
      decision: DailyBriefReviewDecision;
    }) => {
      if (kind === "completion" && (decision === "confirm_done" || decision === "keep_open")) {
        return api.dailyBriefs.reviewCompletion(id, decision);
      }
      if (kind === "seed" && (decision === "track" || decision === "dismiss")) {
        return api.dailyBriefs.reviewSeed(id, decision);
      }
      throw new Error("Invalid follow-up review decision");
    },
    onSuccess: (result) => {
      queryClient.setQueryData<DailyBriefResponse>(DAILY_BRIEF_QUERY_KEY, (current) =>
        current ? applyReviewOverlayToBriefResponse(current, result) : current,
      );
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.success(
        result.review.kind === "completion"
          ? result.review.state === "accepted"
            ? "Follow-up marked done"
            : "Follow-up kept open"
          : result.review.state === "accepted"
            ? "Follow-up tracked"
            : "Follow-up dismissed",
      );
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: DAILY_BRIEF_QUERY_KEY });
      toast.error(error instanceof Error ? error.message : "Failed to review follow-up");
    },
  });
  const updatingReviewId = reviewMutation.isPending ? (reviewMutation.variables?.id ?? null) : null;

  return (
    <TabContentContainer className="mx-auto box-border min-h-[calc(100vh-3rem)] max-w-4xl px-5 py-10 sm:px-10 md:min-h-screen">
      {brief ? (
        <DailyBrief
          brief={brief}
          running={running}
          enabledSections={briefQuery.data?.enabledSections}
          calendarConnected={briefQuery.data?.calendarConnected}
          onOpenChat={(prompt) => {
            void navigate(chatPrefillTargetFromPrompt(prompt));
          }}
          onUpdateTask={(taskId, edit) => updateTaskMutation.mutate({ taskId, edit })}
          onUpdateTaskStatus={(taskId, status, expectedRevision) =>
            updateTaskStatusMutation.mutate({ taskId, status, expectedRevision })
          }
          updatingTaskId={updatingTaskId}
          onReviewTaskProposal={(proposalId, decision) => proposalMutation.mutate({ proposalId, decision })}
          updatingProposalId={proposalMutation.isPending ? (proposalMutation.variables?.proposalId ?? null) : null}
          onReviewFollowup={(kind, id, decision) => reviewMutation.mutate({ kind, id, decision })}
          updatingReviewId={updatingReviewId}
        />
      ) : (
        <DailyBriefEmptyState
          loading={briefQuery.isLoading}
          running={running}
          generating={generateMutation.isPending}
          onGenerate={() => generateMutation.mutate()}
        />
      )}
    </TabContentContainer>
  );
}
