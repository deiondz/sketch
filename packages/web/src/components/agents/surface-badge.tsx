/**
 * Platform glyphs + badges (Slack / WhatsApp / Telegram / ClickUp / web), used
 * on channel headers, project source lists, and the coverage rows so the
 * transport is legible at a glance. Telegram + ClickUp are near-term surfaces.
 */
import { BrowserIcon, SlackBrandIcon, WhatsappBrandIcon } from "@/components/sketch/icons";
import type { Platform } from "@/lib/agents-types";
import { ListChecksIcon, TelegramLogoIcon } from "@phosphor-icons/react";
import type { IconProps } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";
import type { ComponentType } from "react";

interface PlatformMeta {
  Icon: ComponentType<IconProps>;
  label: string;
}

const PLATFORM_META: Record<Platform, PlatformMeta> = {
  slack: { Icon: SlackBrandIcon, label: "Slack" },
  whatsapp: { Icon: WhatsappBrandIcon, label: "WhatsApp" },
  telegram: { Icon: TelegramLogoIcon, label: "Telegram" },
  clickup: { Icon: ListChecksIcon, label: "ClickUp" },
  web: { Icon: BrowserIcon, label: "Web" },
};

export function platformLabel(platform: Platform): string {
  return PLATFORM_META[platform].label;
}

export function PlatformIcon({
  platform,
  size = 13,
  className,
}: {
  platform: Platform;
  size?: number;
  className?: string;
}) {
  const { Icon } = PLATFORM_META[platform];
  return <Icon size={size} weight="fill" className={cn("shrink-0 text-muted-foreground", className)} aria-hidden />;
}

export function SourceBadge({ platform, label, className }: { platform: Platform; label: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border-[0.5px] border-border bg-muted/40 px-2 py-[3px]",
        "text-[11px] font-medium text-muted-foreground",
        className,
      )}
    >
      <PlatformIcon platform={platform} size={11} />
      {label}
    </span>
  );
}
