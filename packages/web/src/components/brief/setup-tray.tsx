import { useHomeDiscovery } from "@/lib/home-discovery";
/**
 * SetupTray — persistent sticky-bottom setup spine for the day-zero / early-days
 * home (after Apeksha's OnboardingSetupTray).
 *
 * This is the FIRST-CLASS home for the load-bearing setup, above all the
 * "Platforms" step (Slack / WhatsApp). Channels are the methods through which
 * Sketch reaches you — until one is connected nothing really works — so the
 * channel step is #1 and the whole strip stays pinned to the bottom of the home
 * (impossible to miss) until setup is complete, then it slides away.
 *
 * Early-days 3-step sequence: Channels → Team → Org Brain. The "Org Brain" step
 * is derived from real connector progress ({@link useHomeDiscovery}) and carries
 * partial X/5 state; the rest are mock-toggled so the flow is walkable. The
 * "next" chip glows yellow.
 *
 * Long-term, the full management surface lives at Settings → Integrations
 * (Channels + Connectors); this tray is the early-days driver.
 */
import { CheckIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { CONNECTOR_CATEGORIES } from "./connector-marks";

type StepKey = "channel" | "teammate" | "integration";

interface StepDef {
  key: StepKey;
  /** Single-noun chip label. */
  label: string;
}

/**
 * The early-days (first ~month) setup spine is deliberately just three things —
 * the load-bearing ones: Channels (how Sketch reaches you), Team, and the Org
 * Brain (the connectors that feed the knowledge graph). Skills / Tasks are
 * discoverable elsewhere (the top-right "+ Add" action and their own surfaces),
 * so they're not part of this gating strip.
 */
const STEPS: StepDef[] = [
  { key: "channel", label: "Channels" },
  { key: "teammate", label: "Team" },
  { key: "integration", label: "Org Brain" },
];

export function SetupTray() {
  const { lifecycleOf, reopenConnect } = useHomeDiscovery();
  const [manual, setManual] = useState<Partial<Record<StepKey, boolean>>>({});
  const [channelMenu, setChannelMenu] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // "Apps" is the KG-integration step — it aggregates the home stepper's
  // categories, so it carries PARTIAL progress (e.g. 2/5) and only completes
  // once every category is connected. The rest are mock-toggled.
  const totalCats = CONNECTOR_CATEGORIES.length;
  const connectedCats = CONNECTOR_CATEGORIES.filter((c) => lifecycleOf(c.source) !== "dormant").length;

  const steps = STEPS.map((s) => {
    if (s.key === "integration") {
      return {
        ...s,
        done: connectedCats === totalCats,
        partial: connectedCats > 0 && connectedCats < totalCats,
        label: connectedCats > 0 && connectedCats < totalCats ? `${s.label} ${connectedCats}/${totalCats}` : s.label,
      };
    }
    return { ...s, done: !!manual[s.key], partial: false };
  });
  const doneCount = steps.filter((s) => s.done).length;
  const allDone = doneCount === STEPS.length;
  const nextKey = steps.find((s) => !s.done)?.key;

  // When 5/5 hits, let the last check pop, then slide the strip away.
  const prevAllDone = useRef(false);
  useEffect(() => {
    if (allDone && !prevAllDone.current) {
      prevAllDone.current = true;
      const t1 = window.setTimeout(() => setLeaving(true), 500);
      const t2 = window.setTimeout(() => setDismissed(true), 850);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    if (!allDone) prevAllDone.current = false;
  }, [allDone]);

  if (dismissed) return null;

  const onChipClick = (key: StepKey) => {
    if (key === "channel") {
      setChannelMenu((v) => !v);
      return;
    }
    if (key === "integration") {
      // Resume KG setup — reopens the "Set up your Org Brain" modal (skips the
      // intro since something's already connected) to finish remaining categories.
      reopenConnect();
      return;
    }
    setManual((m) => ({ ...m, [key]: !m[key] }));
  };

  const connectChannel = () => {
    setManual((m) => ({ ...m, channel: true }));
    setChannelMenu(false);
  };

  const hide = () => {
    setLeaving(true);
    window.setTimeout(() => setDismissed(true), 300);
  };

  return (
    <div
      className={`pointer-events-none sticky bottom-0 z-30 transition-all duration-300 ease-out ${
        leaving ? "translate-y-full opacity-0" : "translate-y-0 opacity-100"
      }`}
    >
      {channelMenu && <ChannelMenu onConnect={connectChannel} onClose={() => setChannelMenu(false)} />}

      <div className="pointer-events-auto flex w-full items-center gap-5 border-t border-border bg-background/95 px-5 py-2.5 backdrop-blur">
        <span className="shrink-0 whitespace-nowrap text-[12px] text-muted-foreground">
          <span className="font-medium text-foreground">Set up</span>
          <span className="mx-1.5 text-foreground/30">·</span>
          <span className="tabular-nums">
            {doneCount}/{STEPS.length}
          </span>
        </span>

        <div className="flex min-w-0 items-center gap-1.5">
          {steps.map((step, i) => (
            <StepChip
              key={step.key}
              index={i + 1}
              label={step.label}
              done={step.done}
              isNext={step.key === nextKey}
              partial={step.partial}
              onClick={() => onChipClick(step.key)}
            />
          ))}
        </div>

        <button
          type="button"
          onClick={hide}
          aria-label="Hide setup"
          className="ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <XIcon size={13} weight="bold" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function StepChip({
  index,
  label,
  done,
  isNext,
  partial,
  onClick,
}: {
  index: number;
  label: string;
  done: boolean;
  isNext: boolean;
  partial: boolean;
  onClick: () => void;
}) {
  // Partial (the KG "Apps" step mid-progress) reads as a lighter yellow than the
  // full-yellow "next" focal chip — in-progress, not the primary CTA.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={done}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-all duration-150 ease-out hover:-translate-y-px ${
        done
          ? "bg-foreground/[0.06] text-foreground/60 hover:bg-foreground/[0.09]"
          : isNext
            ? "bg-[#FEED01] text-[#1a1a18] hover:brightness-95"
            : partial
              ? "bg-[#FEED01]/25 text-foreground hover:bg-[#FEED01]/35"
              : "bg-foreground/[0.04] text-foreground/70 hover:bg-foreground/[0.07]"
      }`}
    >
      <span
        className={`flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold tabular-nums ${
          done
            ? "bg-foreground/15 text-foreground/70"
            : isNext
              ? "bg-[#1a1a18]/10 text-[#1a1a18]"
              : partial
                ? "bg-[#caa800]/25 text-[#8a7400]"
                : "bg-foreground/10 text-foreground/60"
        }`}
      >
        {done ? <CheckIcon size={9} weight="bold" aria-hidden /> : index}
      </span>
      {label}
    </button>
  );
}

function ChannelMenu({ onConnect, onClose }: { onConnect: () => void; onClose: () => void }) {
  return (
    <div className="pointer-events-auto absolute bottom-[calc(100%+8px)] left-5 z-10 w-[260px] rounded-[12px] border-[0.5px] border-border bg-background p-3 shadow-lg">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-[13px] font-semibold text-foreground">Where should Sketch reach you?</p>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
            Connect a channel so Sketch can deliver your brief and nudges.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="-mr-1 -mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 hover:bg-muted/60 hover:text-foreground"
        >
          <XIcon size={12} weight="bold" aria-hidden />
        </button>
      </div>
      <div className="mt-3 flex flex-col gap-1.5">
        <ChannelOption label="Slack" hint="Connect the workspace" brand="#4A154B" onClick={onConnect} />
        <ChannelOption label="WhatsApp" hint="Link your number" brand="#25D366" onClick={onConnect} />
      </div>
    </div>
  );
}

function ChannelOption({
  label,
  hint,
  brand,
  onClick,
}: { label: string; hint: string; brand: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex items-center gap-2.5 rounded-[10px] border-[0.5px] border-border bg-background px-3 py-2 text-left transition-colors hover:border-foreground/25 hover:bg-muted/30"
    >
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[12px] font-bold text-white"
        style={{ background: brand }}
        aria-hidden
      >
        {label[0]}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-foreground">{label}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
      <span className="text-[11px] font-medium text-muted-foreground transition-colors group-hover:text-foreground">
        Connect →
      </span>
    </button>
  );
}
