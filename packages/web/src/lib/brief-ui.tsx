import { type ReactNode, createContext, useContext, useMemo, useState } from "react";
import type { AdminItem, BriefMeeting, PipelineRow, RecentItem, TodoItem, Workstream } from "./brief-types";

/**
 * UI state for "The Brief". The page is a set of compact rows; full detail opens
 * in a single right-hand drawer (source link + the one chat action) so the page
 * barely scrolls. Presentation-only state.
 */
export type BriefDrawerState =
  | { kind: "meeting"; meeting: BriefMeeting }
  | { kind: "workstream"; workstream: Workstream }
  | { kind: "pipeline"; row: PipelineRow }
  | { kind: "todo"; todo: TodoItem }
  | { kind: "recent"; item: RecentItem }
  | { kind: "admin"; item: AdminItem };

interface BriefUiValue {
  state: BriefDrawerState | null;
  openDetail: (state: BriefDrawerState) => void;
  close: () => void;
}

const BriefUiContext = createContext<BriefUiValue | null>(null);

export function BriefUiProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<BriefDrawerState | null>(null);

  const value = useMemo<BriefUiValue>(
    () => ({
      state,
      openDetail: (next) => setState(next),
      close: () => setState(null),
    }),
    [state],
  );

  return <BriefUiContext.Provider value={value}>{children}</BriefUiContext.Provider>;
}

export function useBriefUi(): BriefUiValue {
  const ctx = useContext(BriefUiContext);
  if (!ctx) throw new Error("useBriefUi must be used within a BriefUiProvider");
  return ctx;
}
