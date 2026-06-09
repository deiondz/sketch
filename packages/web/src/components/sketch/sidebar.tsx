/**
 * Sketch sidebar — Variant F (the Claude-style rail).
 *
 * Width 256px expanded, 52px collapsed. Anchored full-height of the viewport.
 * Top-down: brand row, the pinned **New chat** action (accented with a yellow
 * outline so it reads as the primary action), the pinned surfaces, the **More**
 * disclosure (config cluster), then the always-on **Recents** body (web-only
 * Sketch chats), and the account zone pinned to the bottom (credits /
 * setup-nudge / paused + profile chip).
 *
 * Recents are always-on whenever the rail is expanded, regardless of the active
 * destination — and web-only: your conversations with Sketch in the browser,
 * never Slack/WhatsApp threads or Echo's contact conversations.
 *
 * Active-route logic: Home is active across /home/*, /chat/*, and /conversations
 * — they're all conceptually parts of the same chat surface.
 */
import { CreditsCard, type CreditsCardProps } from "@/components/sketch/credits-card";
import { ExpandToggle } from "@/components/sketch/expand-toggle";
import { ChevronDownIcon, NewChatIcon, PauseCircleIcon, PlusIcon } from "@/components/sketch/icons";
import { ProfileChip, type ProfileChipProps } from "@/components/sketch/profile-chip";
import { useSidebarState } from "@/components/sketch/sidebar-context";
import { SidebarSetupNudge, type SidebarSetupNudgeProps } from "@/components/sketch/sidebar-setup-nudge";
import type { ChatStatus, ChatSummary } from "@/lib/chats-mock";
import type { NavF, NavItem } from "@/lib/nav-variants";
import { useTheme } from "@sketch/ui/hooks/use-theme";
import { cn } from "@sketch/ui/lib/utils";
import { Link, useLocation } from "@tanstack/react-router";
import { type KeyboardEvent, type MouseEvent, useCallback, useState } from "react";

/** Helper for the rail click-to-expand: was the click on an existing button/link? */
function isOnInteractiveElement(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest('button, a, [role="button"]'));
}

/**
 * Home is the canonical chat surface — active across /home/*, /chat/*, and
 * /conversations rather than a simple equality.
 */
function isHomeHref(href: string): boolean {
  return href === "/home" || href.startsWith("/home/");
}

function isItemActive(pathname: string, href: string): boolean {
  if (isHomeHref(href)) {
    return (
      pathname === "/home" ||
      pathname.startsWith("/home/") ||
      pathname.startsWith("/chat/") ||
      pathname === "/conversations"
    );
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export interface SketchSidebarProps {
  /** Variant F nav config — pinned surfaces + the `More` cluster. */
  nav: NavF;
  profile: ProfileChipProps;
  /** Workspace / org name shown under "Sketch" in the brand row. */
  orgName: string;
  /** Web-only Sketch chats, newest-first, for the always-on Recents body. */
  recents: ChatSummary[];
  /** Starts a new chat (opens the drawer over the current surface). */
  onNewChat: () => void;
  /** When provided, renders the credits card between Recents and the profile chip. */
  credits?: CreditsCardProps;
  /** When true, the credits card slot is replaced with a "Account paused" line. */
  paused?: boolean;
  /**
   * Optional setup-progress nudge. Shown above the credits/profile area while
   * setup is in progress. Mutually exclusive with `credits`.
   */
  setupNudge?: SidebarSetupNudgeProps;
}

export function SketchSidebar({
  nav,
  profile,
  orgName,
  recents,
  onNewChat,
  credits,
  paused,
  setupNudge,
}: SketchSidebarProps) {
  const { collapsed, toggle } = useSidebarState();
  const location = useLocation();
  const pathname = location.pathname;

  /**
   * Click/Enter/Space anywhere on empty rail space expands (collapsed only).
   * Bails out if the target landed on a real button/link so nav items still
   * navigate and the search trigger still opens its palette without also
   * expanding.
   */
  const handleRailClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!collapsed) return;
      if (isOnInteractiveElement(event.target)) return;
      toggle();
    },
    [collapsed, toggle],
  );
  const handleRailKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!collapsed) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      if (isOnInteractiveElement(event.target)) return;
      event.preventDefault();
      toggle();
    },
    [collapsed, toggle],
  );

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      onClick={collapsed ? handleRailClick : undefined}
      onKeyDown={collapsed ? handleRailKeyDown : undefined}
      className={cn(
        // `group/rail` lets the ExpandToggle react to hovers on the whole rail.
        "group/rail relative flex h-screen flex-col bg-sidebar border-r border-border",
        collapsed ? "w-[52px] py-[14px] px-0 cursor-pointer" : "w-[256px] px-[12px] py-[14px]",
        "shrink-0 select-none",
      )}
    >
      {/* Brand row — Sketch logo + org name. The collapse/expand toggle is NOT
       * here; it lives as a single floating <ExpandToggle /> on the right edge
       * in both states, just flipping chevron direction. */}
      <BrandRow collapsed={collapsed} orgName={orgName} />

      <ExpandToggle
        onClick={toggle}
        ariaLabel={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        direction={collapsed ? "right" : "left"}
      />

      {/* New chat — the pinned action that starts a conversation. */}
      <NewChatButton collapsed={collapsed} onClick={onNewChat} />

      {/* Add integration — a quieter secondary action paired under New chat,
       * linking to the Integrations page so connecting a source is reachable
       * from every page rather than living on the home masthead. */}
      <SidebarAddButton collapsed={collapsed} />

      {/* Pinned surfaces + the More disclosure (config cluster). */}
      <nav className="mt-[10px] flex flex-col">
        <div className="flex flex-col gap-[2px]">
          {nav.pinned.map((item) => (
            <NavItemLink
              key={item.href}
              item={item}
              collapsed={collapsed}
              isActive={isItemActive(pathname, item.href)}
            />
          ))}
        </div>
        <MoreDisclosure items={nav.more} collapsed={collapsed} pathname={pathname} />
      </nav>

      {/* Recents — the always-on scrolling body (expanded only). The "More"
       * divider above already separates it from the pinned surfaces. */}
      {!collapsed && <RecentsSection recents={recents} className="mt-[12px] min-h-0 flex-1" />}

      {/* Account zone — setup-nudge / credits / paused + profile chip, pinned to
       * the bottom of the rail. */}
      <div
        className={cn(collapsed ? "mt-auto flex flex-col" : "mt-[10px] flex flex-col border-t border-border pt-[10px]")}
      >
        {/* Precedence: setupNudge wins while setup is in progress, then credits,
         * then paused. */}
        {setupNudge && (
          <div className={collapsed ? "mt-[14px] flex justify-center" : ""}>
            <SidebarSetupNudge {...setupNudge} />
          </div>
        )}

        {!setupNudge && !paused && credits && !collapsed && (
          <div className="mb-[6px]">
            <CreditsCard {...credits} />
          </div>
        )}

        {!setupNudge && paused && !collapsed && <PausedCard />}

        <ProfileChip {...profile} collapsed={collapsed} />
      </div>
    </aside>
  );
}

/**
 * The pinned New-chat action. Styled to match the nav-item rows (muted icon +
 * label) so the sidebar's top reads as one consistent list; renders an icon
 * button on the collapsed rail.
 */
function NewChatButton({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  return (
    <Tooltip label="New chat" disabled={!collapsed}>
      <button
        type="button"
        onClick={onClick}
        aria-label="New chat"
        className={cn(
          "flex w-full items-center rounded-[6px] font-normal transition-colors duration-100 ease-out cursor-pointer",
          "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
          "focus:outline-none focus-visible:bg-foreground/[0.07] focus-visible:text-foreground",
          collapsed ? "h-[30px] w-[30px] mx-auto justify-center" : "px-[8px] py-[7px] gap-[10px] text-[13px]",
        )}
      >
        <NewChatIcon size={16} aria-hidden />
        {!collapsed && <span className="flex-1 text-left">New chat</span>}
      </button>
    </Tooltip>
  );
}

/**
 * The `Add integration` secondary action — a quiet companion under New chat that
 * links straight to the Integrations page. Lives in the rail so connecting a new
 * source is reachable from every page, not just the home masthead. Renders
 * full-width when expanded and an icon button on the collapsed rail.
 */
function SidebarAddButton({ collapsed }: { collapsed: boolean }) {
  return (
    <Tooltip label="Add integration" disabled={!collapsed}>
      <Link
        to="/integrations"
        aria-label="Add integration"
        className={cn(
          "flex items-center rounded-[6px] font-normal transition-colors duration-100 ease-out cursor-pointer",
          "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
          "focus:outline-none focus-visible:bg-foreground/[0.07] focus-visible:text-foreground",
          collapsed
            ? "mt-[2px] h-[30px] w-[30px] mx-auto justify-center"
            : "mt-[2px] w-full px-[8px] py-[7px] gap-[10px] text-[13px]",
        )}
      >
        <PlusIcon size={16} aria-hidden />
        {!collapsed && <span className="flex-1 text-left">Add integration</span>}
      </Link>
    </Tooltip>
  );
}

/**
 * The `More` disclosure — absorbs the config cluster (Channels, Integrations,
 * Team, Usage, Settings). Collapsed-rail shows the items inline as icons; the
 * expanded rail folds them behind a chevron header (auto-opens when a child
 * route is active).
 */
function MoreDisclosure({ items, collapsed, pathname }: { items: NavItem[]; collapsed: boolean; pathname: string }) {
  const hasActiveChild = items.some((item) => isItemActive(pathname, item.href));
  const [open, setOpen] = useState(hasActiveChild);
  const showItems = collapsed || open || hasActiveChild;

  if (collapsed) {
    return (
      <div className="mt-[8px] flex flex-col gap-[2px] border-t border-border pt-[8px]">
        {items.map((item) => (
          <NavItemLink key={item.href} item={item} collapsed isActive={isItemActive(pathname, item.href)} />
        ))}
      </div>
    );
  }

  const isOpen = open || hasActiveChild;

  /**
   * Expanded rail: "More" lives ON the divider that separates the pinned
   * surfaces from Recents — a label sitting between two rules — instead of
   * eating a full nav row. The whole strip is the click target (hover darkens
   * the rules + label so it reads as interactive), and the config items unfold
   * directly beneath it.
   */
  return (
    <div className="mt-[6px] flex flex-col">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-label={isOpen ? "Hide more destinations" : "Show more destinations"}
        className="group flex w-full items-center gap-[8px] py-[5px] focus:outline-none"
      >
        <span className="h-px flex-1 bg-border transition-colors group-hover:bg-foreground/25" aria-hidden />
        <span className="flex items-center gap-[3px] font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/70 transition-colors group-hover:text-foreground">
          More
          <ChevronDownIcon
            size={11}
            aria-hidden
            className={cn("transition-transform duration-150", !isOpen && "-rotate-90")}
          />
        </span>
        <span className="h-px flex-1 bg-border transition-colors group-hover:bg-foreground/25" aria-hidden />
      </button>
      {showItems && (
        <div className="mt-[4px] flex flex-col gap-[2px]">
          {items.map((item) => (
            <NavItemLink key={item.href} item={item} collapsed={false} isActive={isItemActive(pathname, item.href)} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Brand row — logo carries the brand; the wordmark is dropped so the org name
 * reads at proper presence beside the icon. No collapse button here.
 */
function BrandRow({ collapsed, orgName }: { collapsed: boolean; orgName: string }) {
  const { resolvedTheme } = useTheme();
  const logoSrc = resolvedTheme === "dark" ? "/logos/sketch-icon-dark.png" : "/logos/sketch-icon-light.png";

  return (
    <div className={cn("mb-3 flex items-center", collapsed ? "justify-center px-0" : "gap-[10px] px-[8px] py-[4px]")}>
      <img src={logoSrc} alt="Sketch" className="h-[28px] w-[28px] shrink-0 select-none" draggable={false} />
      {!collapsed && (
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground tracking-tight">
          {orgName}
        </span>
      )}
    </div>
  );
}

function NavItemLink({ item, collapsed, isActive }: { item: NavItem; collapsed: boolean; isActive: boolean }) {
  const Icon = item.icon;
  return (
    <Tooltip label={item.label} disabled={!collapsed}>
      <Link
        to={item.href}
        className={cn(
          "group relative flex items-center rounded-[6px] transition-colors duration-100 ease-out cursor-pointer",
          "focus:outline-none focus-visible:bg-foreground/[0.07] focus-visible:text-foreground",
          isActive
            ? "text-foreground font-medium bg-foreground/[0.07]"
            : "text-muted-foreground font-normal hover:bg-foreground/[0.04] hover:text-foreground",
          collapsed ? "h-[30px] w-[30px] mx-auto justify-center" : "px-[8px] py-[7px] gap-[10px] text-[13px]",
        )}
        aria-current={isActive ? "page" : undefined}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon size={16} aria-hidden />
        </span>
        {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
      </Link>
    </Tooltip>
  );
}

/** Status dot accent for a Recents row. */
const STATUS_DOT: Record<ChatStatus, string> = {
  "needs-input": "bg-[#FEED01]",
  working: "bg-amber-500",
  recent: "bg-transparent border-[1.5px] border-muted-foreground/40",
};

function RecentsSection({ recents, className }: { recents: ChatSummary[]; className?: string }) {
  return (
    <div className={cn("flex flex-col", className)}>
      <div className="mb-[6px] flex items-center px-[8px]">
        <span className="font-mono text-[11px] uppercase text-muted-foreground tracking-[0.08em]">Recents</span>
      </div>
      <div className="-mx-[4px] flex min-h-0 flex-1 flex-col gap-[1px] overflow-y-auto px-[4px]">
        {recents.length === 0 ? (
          <p className="px-[8px] py-[6px] text-[12px] text-muted-foreground/70">No conversations yet.</p>
        ) : (
          recents.map((chat) => <RecentRow key={chat.id} chat={chat} />)
        )}
      </div>
      <Link
        to="/chats"
        className="mt-[4px] px-[8px] py-[5px] text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        Show all →
      </Link>
    </div>
  );
}

function RecentRow({ chat }: { chat: ChatSummary }) {
  return (
    <Link
      to="/chats/$chatId"
      params={{ chatId: chat.id }}
      className="group flex items-center gap-[8px] rounded-[6px] px-[8px] py-[6px] transition-colors hover:bg-foreground/[0.04]"
    >
      <span className={cn("size-[7px] shrink-0 rounded-full", STATUS_DOT[chat.status])} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{chat.title}</span>
      <span className="shrink-0 text-[10px] text-muted-foreground/70">{chat.statusLabel}</span>
    </Link>
  );
}

/**
 * Inverted-palette tooltip used only when the sidebar is collapsed. Pure CSS
 * hover with a 120ms fade — no JS positioning needed since the trigger is a
 * fixed-width icon button.
 */
function Tooltip({ label, disabled, children }: { label: string; disabled?: boolean; children: React.ReactNode }) {
  if (disabled) return <>{children}</>;
  return (
    <span className="group/tooltip relative inline-flex">
      {children}
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-[8px] z-50",
          "whitespace-nowrap rounded-[6px] px-[9px] py-[4px] text-[11px] font-medium",
          "bg-foreground text-background",
          "opacity-0 transition-opacity duration-[120ms] ease-out",
          "group-hover/tooltip:opacity-100 group-focus-within/tooltip:opacity-100",
        )}
      >
        {label}
      </span>
    </span>
  );
}

/**
 * Paused-state indicator that mirrors CreditsCard's container shape so the
 * sidebar's silhouette doesn't change between active and paused states.
 */
function PausedCard() {
  return (
    <output
      aria-label="Account paused"
      className="mb-[6px] flex w-full flex-col gap-[6px] rounded-[8px] px-[10px] py-[9px]"
    >
      <span className="flex items-center gap-[10px]">
        <PauseCircleIcon size={16} weight="fill" aria-hidden className="shrink-0 text-destructive" />
        <span className="flex-1 text-[13px] font-medium leading-none text-destructive">Account paused</span>
      </span>
      <span className="h-[2px] w-full rounded-full bg-destructive/25" aria-hidden>
        <span className="block h-full w-full rounded-full bg-destructive/70" />
      </span>
    </output>
  );
}
