import type { ActionType, BriefAction } from "@/lib/brief-types";
import {
  ArrowBendUpRightIcon,
  ArrowRightIcon,
  BellSimpleIcon,
  ChatCircleIcon,
  FileTextIcon,
  type IconProps,
  NotePencilIcon,
  PaperPlaneTiltIcon,
  RocketLaunchIcon,
} from "@phosphor-icons/react";
import type { ComponentType } from "react";

/**
 * Type-driven action registry. The agent emits an action `type`; the UI maps it
 * to a button label + icon. Adding a new action type is a single entry here —
 * unknown types fall back to {@link FALLBACK}.
 */
export interface ActionVisual {
  defaultLabel: string;
  icon: ComponentType<IconProps>;
}

const FALLBACK: ActionVisual = {
  defaultLabel: "Open in Sketch",
  icon: ArrowRightIcon,
};

export const ACTION_REGISTRY: Record<ActionType, ActionVisual> = {
  linear: { defaultLabel: "Ask Claude to start", icon: RocketLaunchIcon },
  email: { defaultLabel: "Draft & send", icon: PaperPlaneTiltIcon },
  reminder: { defaultLabel: "Send reminder", icon: BellSimpleIcon },
  meeting: { defaultLabel: "Prep with Sketch", icon: NotePencilIcon },
  deal: { defaultLabel: "Follow up", icon: ArrowBendUpRightIcon },
  thread: { defaultLabel: "Open thread", icon: ChatCircleIcon },
  notes: { defaultLabel: "Catch me up", icon: FileTextIcon },
  generic: FALLBACK,
};

export function resolveActionVisual(action: BriefAction): ActionVisual {
  return ACTION_REGISTRY[action.type] ?? FALLBACK;
}
