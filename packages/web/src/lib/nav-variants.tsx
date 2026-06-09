/**
 * Navigation — Variant F (the Claude-style sidebar).
 *
 * Variant F supersedes the earlier D/E comparison harness and ships as the
 * single nav. Its structure mirrors the Claude desktop app:
 *
 *   ⊕  New chat                ← pinned action; starts a chat (drawer)
 *   ──────────────────────────
 *   ⌂  Home · ◆ Agents · ▣ Projects · ◈ Knowledge · ⏲ Automations
 *   ⌄  More                    ← disclosure: Channels · Integrations · Team · Usage · Settings
 *   ──────────────────────────
 *   RECENTS                    ← always-on (web-only chats), the scrolling body
 *   ──────────────────────────
 *   👤 account
 *
 * The config cluster lives behind the `More` disclosure inside the rail again —
 * there is no top-right workspace toolbar (that was variant E, now removed).
 * "Automations" routes to `/scheduled-tasks`; "Knowledge" routes to `/files`.
 *
 * Frontend-only: every entry routes to an existing page. See
 * `.planning/navigation/.../SHELL_NAV_F_AND_HOMEPAGE_BRIEF.md`.
 */
import {
  AgentsIcon,
  CalendarTimeIcon,
  ChannelsIcon,
  ChartBarIcon,
  GearIcon,
  HomeIcon,
  type IconProps,
  KnowledgeIcon,
  ProjectsIcon,
  PuzzleIcon,
  UsersIcon,
} from "@/components/sketch/icons";
import type { ComponentType } from "react";

export interface NavItem {
  label: string;
  href: string;
  icon: ComponentType<IconProps>;
}

export interface NavF {
  /** Pinned daily-driver surfaces, shown above the `More` disclosure. */
  pinned: NavItem[];
  /** Config / admin cluster, absorbed by the collapsible `More` disclosure. */
  more: NavItem[];
}

const HOME: NavItem = { label: "Home", href: "/home", icon: HomeIcon };
const AGENTS: NavItem = { label: "Agents", href: "/agents", icon: AgentsIcon };
const PROJECTS: NavItem = { label: "Projects", href: "/projects", icon: ProjectsIcon };
/** "Knowledge" routes to the existing /files page. */
const KNOWLEDGE: NavItem = { label: "Knowledge", href: "/files", icon: KnowledgeIcon };
/** "Automations" routes to the existing /scheduled-tasks page. */
const AUTOMATIONS: NavItem = { label: "Automations", href: "/scheduled-tasks", icon: CalendarTimeIcon };

const CHANNELS: NavItem = { label: "Channels", href: "/channels", icon: ChannelsIcon };
const INTEGRATIONS: NavItem = { label: "Integrations", href: "/integrations", icon: PuzzleIcon };
const TEAM: NavItem = { label: "Team", href: "/team", icon: UsersIcon };
const USAGE: NavItem = { label: "Usage", href: "/usage", icon: ChartBarIcon };
const SETTINGS: NavItem = { label: "Settings", href: "/settings", icon: GearIcon };

/** Variant F — the single shipping nav. */
export const NAV_F: NavF = {
  pinned: [HOME, AGENTS, PROJECTS, KNOWLEDGE, AUTOMATIONS],
  more: [CHANNELS, INTEGRATIONS, TEAM, USAGE, SETTINGS],
};
