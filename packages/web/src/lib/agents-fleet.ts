/**
 * The agent taxonomy the surface is organized around — two classes, split by
 * whether you hold a *conversation* with the agent:
 *
 * - **active**     — you talk to it / it holds a dialogue. **Sketch** is the
 *                    default active presence (you talk to it everywhere); **Echo**
 *                    is active too — a fleet of conversationalists, one per line.
 *                    Active agents can multiply (Sketch default + Echo lines + more).
 * - **background** — defined, headless, single-purpose, opt-in. Each does one
 *                    specific job: **Brief** compiles your morning brief, **Scout**
 *                    triages inbound, **Atlas** turns chatter into to-dos. Not a
 *                    generic read — a switch you turn on and configure. Each is a
 *                    single agent; its surfaces / projects are *config*, not instances.
 *
 * This file is the single source for that taxonomy so the roster and the detail
 * page agree.
 */
import type { AgentRole, AgentStatus, AgentSurface, EchoType } from "./agents-types";

export type AgentClass = "active" | "background";

const ACTIVE_IDS = new Set(["sketch", "echo"]);

export function agentClass(role: AgentRole): AgentClass {
  return ACTIVE_IDS.has(role.id) ? "active" : "background";
}

/** Echo is the one active agent that multiplies — a fleet of lines, each its own activation. */
export function isFleet(role: AgentRole): boolean {
  return role.id === "echo";
}

/** Plain-language, one-line descriptions — what each agent does, for a human. */
export const AGENT_BLURB: Record<string, string> = {
  sketch: "Your assistant. Talk to it anywhere — it answers, routes work, and builds on wired projects.",
  echo: "Holds the conversation with people on WhatsApp, end to end — one line at a time.",
  brief: "Compiles your morning brief — what needs you, what the team handled, what's blocked.",
  scout: "Triages your inbound — email, calendar, LinkedIn — and drafts the reply.",
  atlas: "Turns conversations and meetings into owned to-dos and reminders.",
};

/** A standing line under Echo — the unit the roster lists and links to. */
export interface FleetInstance {
  /** Stable id, also the `?instance=` search param. */
  id: string;
  /** What this line is called, e.g. "Sales line". */
  label: string;
  /** The differentiating shape, e.g. "Lead qualifier". */
  shape: string;
  /** A secondary detail, e.g. a number. */
  meta?: string;
  status: AgentStatus;
  needsYou?: boolean;
}

/** How Echo refers to its lines + its "add" affordance. */
export const FLEET_NOUN: Record<string, { plural: string; addLabel: string }> = {
  echo: { plural: "Lines", addLabel: "New line" },
};

const ECHO_TYPE_LABEL: Record<EchoType, string> = {
  qualifier: "Lead qualifier",
  support: "Customer support",
  success: "Client success",
};

/** The live lines of Echo, read from the surface. Returns [] for any non-fleet role. */
export function fleetInstances(roleId: string, surface: AgentSurface): FleetInstance[] {
  if (roleId !== "echo") return [];
  return (surface.echoFleet?.instances ?? []).map((i) => ({
    id: i.id,
    label: i.name,
    shape: ECHO_TYPE_LABEL[i.type],
    meta: i.number.split("—")[0]?.trim() ?? i.number,
    status: i.threads.some((t) => t.status === "awaiting-you") ? "waiting" : i.active ? "working" : "paused",
    needsYou: i.threads.some((t) => t.status === "awaiting-you"),
  }));
}

/** A line you can spin up under Echo — the activation modal's choices. */
export interface ActivationShape {
  id: string;
  /** What the new line is called once activated, e.g. "Lead qualifier line". */
  label: string;
  /** One line on what this shape does. */
  description: string;
  /** A two-letter avatar token (the add-integration row look). */
  token: string;
  /** What it needs before it can run, surfaced as a one-line note in the modal. */
  needs?: string;
}

/**
 * The catalog of lines Echo can instantiate. Picking one writes the line's brief,
 * tools and skills from the shape — so activation is "pick the shape → it's live".
 */
export const ACTIVATION_SHAPES: Record<string, ActivationShape[]> = {
  echo: [
    {
      id: "qualifier",
      label: "Lead qualifier line",
      description: "Qualifies inbound leads end to end on WhatsApp.",
      token: "📡",
      needs: "A WhatsApp number",
    },
    {
      id: "support",
      label: "Customer support line",
      description: "Answers customers from your product docs.",
      token: "📡",
      needs: "A WhatsApp number",
    },
    {
      id: "success",
      label: "Client success line",
      description: "Holds the account conversation proactively.",
      token: "📡",
      needs: "A WhatsApp number",
    },
  ],
};
