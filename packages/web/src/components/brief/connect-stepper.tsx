/**
 * Cold-start connect stepper (day-zero spec §2) — a guided, one-category-at-a-time
 * picker that replaces the old all-at-once chip row.
 *
 * The pitch's mental model is "your context lives in a few places, each fed by a
 * few tools." So we ask one question at a time ("Where do your meetings get
 * recorded?") and list that category's tools as integration rows. Each row has a
 * Connect button; clicking it connects THAT tool directly (the real OAuth
 * granularity) — no separate category-level button. The card also carries its own
 * payoff line, so connecting and "what you'll get" live together. Swipe to the
 * next category with the nav arrows or the progress dots.
 *
 * Liveliness: cards slide on a track, the Connect pill highlights on row hover,
 * and a clicked row runs a brief connecting spinner → "Connected" check.
 *
 * Connecting is MOCKED via {@link useHomeDiscovery}: clicking Connect flips the
 * row to a connecting spinner and starts that category's discovery in place. The
 * real path is the provider's OAuth redirect, then a sync triggered on return
 * (see the backend seams documented in that store).
 */
import type { BriefSource } from "@/lib/brief-types";
import { SOURCE_META, type SectionLifecycle, useHomeDiscovery } from "@/lib/home-discovery";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, CircleNotchIcon, SparkleIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { CONNECTORS, CONNECTOR_CATEGORIES, ConnectorMark } from "./connector-marks";

/** Per-tool connect status (absent = idle / not yet connected). */
type ToolStatus = "connecting" | "connected";

/** The lead question per category — phrased as "which of your tools is this?". */
const QUESTIONS: Partial<Record<BriefSource, string>> = {
  calendar: "Where do your meetings get recorded?",
  misc: "Which inbox do you live in?",
  tasks: "Where do your tasks live?",
  crm: "What do you run your pipeline in?",
  projects: "Where do your docs live?",
};

export function ConnectStepper({ embedded = false }: { embedded?: boolean } = {}) {
  const { connect, lifecycleOf, finishFlow } = useHomeDiscovery();
  const cats = CONNECTOR_CATEGORIES;
  const last = cats.length - 1;
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<Record<string, ToolStatus>>({});
  const timers = useRef<number[]>([]);

  useEffect(
    () => () => {
      for (const t of timers.current) window.clearTimeout(t);
    },
    [],
  );

  const go = (i: number) => setIndex(Math.max(0, Math.min(last, i)));

  const connectTool = (id: string, source: BriefSource) => {
    if (status[id]) return;
    setStatus((s) => ({ ...s, [id]: "connecting" }));
    // MOCK OAuth: the real path opens the provider's OAuth flow and triggers a
    // sync on return; here we start the category's discovery and fake the round-trip.
    connect(source);
    const t = window.setTimeout(() => setStatus((s) => ({ ...s, [id]: "connected" })), 850);
    timers.current.push(t);
  };

  const advance = () => {
    if (index >= last) {
      finishFlow();
      return;
    }
    go(index + 1);
  };

  return (
    <div className={embedded ? "" : "rounded-[14px] border-[0.5px] border-border bg-muted/20 p-6"}>
      {!embedded && (
        <>
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Get started</p>
          <h2 className="mt-1.5 text-[16px] font-semibold text-foreground">Connect your context</h2>
          <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
            Tap the tools you use and Sketch starts wiring your brief: one timeline per person, with drafts and
            reminders on top.
          </p>
        </>
      )}

      {/* progress dots double as jump-nav + connected indicators */}
      <div className={`${embedded ? "" : "mt-5"} flex items-center gap-2`}>
        {cats.map((cat, i) => {
          const done = lifecycleOf(cat.source) !== "dormant";
          const active = i === index;
          return (
            <button
              key={cat.source}
              type="button"
              onClick={() => go(i)}
              aria-label={`Go to ${cat.label}${done ? " (connected)" : ""}`}
              aria-current={active}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                active ? "w-7" : "w-1.5 hover:w-3"
              } ${done ? "bg-[#caa800]" : active ? "bg-foreground/60" : "bg-border"}`}
            />
          );
        })}
        <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/60">
          {index + 1} / {cats.length}
        </span>
      </div>

      {/* sliding track of category cards */}
      <div className="mt-4 overflow-hidden">
        <div
          className="flex transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ width: `${cats.length * 100}%`, transform: `translateX(-${index * (100 / cats.length)}%)` }}
        >
          {cats.map((cat) => (
            <div key={cat.source} style={{ width: `${100 / cats.length}%` }} className="px-0.5">
              <CategoryCard
                source={cat.source}
                label={cat.label}
                connectors={cat.connectors}
                question={QUESTIONS[cat.source] ?? `Which tools do you use for ${cat.label.toLowerCase()}?`}
                lifecycle={lifecycleOf(cat.source)}
                status={status}
                onConnectTool={connectTool}
                onSkip={advance}
              />
            </div>
          ))}
        </div>
      </div>

      {/* card nav — Next advances; the last card hands off to the day-1 home */}
      <div className="mt-5 flex items-center justify-between">
        <NavArrow dir="prev" disabled={index === 0} onClick={() => go(index - 1)} />
        <button
          type="button"
          onClick={advance}
          className={`group flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium transition-all ${
            index === last
              ? "bg-[#FEED01] text-[#412402] hover:bg-[#FEED01]/85"
              : "border-[0.5px] border-border text-foreground hover:border-foreground/30 hover:bg-muted/50"
          }`}
        >
          {index === last ? "See my brief" : "Next"}
          <ArrowRightIcon
            size={12}
            weight="bold"
            className="transition-transform group-hover:translate-x-0.5"
            aria-hidden
          />
        </button>
      </div>
    </div>
  );
}

function CategoryCard({
  source,
  label,
  connectors,
  question,
  lifecycle,
  status,
  onConnectTool,
  onSkip,
}: {
  source: BriefSource;
  label: string;
  connectors: string[];
  question: string;
  lifecycle: SectionLifecycle;
  status: Record<string, ToolStatus>;
  onConnectTool: (id: string, source: BriefSource) => void;
  onSkip: () => void;
}) {
  const connected = lifecycle !== "dormant";

  return (
    <div className="rounded-[12px] border-[0.5px] border-border bg-background p-5">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
        {connected && (
          <span className="flex items-center gap-1 rounded-full bg-[#caa800]/15 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-[#8a7400]">
            <CheckIcon size={9} weight="bold" aria-hidden />
            Connected
          </span>
        )}
      </div>

      <p className="mt-2 text-[15px] font-medium leading-snug text-foreground">{question}</p>

      <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-relaxed text-muted-foreground">
        <SparkleIcon size={12} weight="fill" className="mt-0.5 shrink-0 text-[#caa800]" aria-hidden />
        {SOURCE_META[source].promise}
      </p>

      <div className="mt-3.5 divide-y divide-border/50 overflow-hidden rounded-[10px] border-[0.5px] border-border">
        {connectors.map((id) => (
          <ToolRow key={id} id={id} status={status[id]} onClick={() => onConnectTool(id, source)} />
        ))}
      </div>

      <div className="mt-4 flex min-h-[20px] items-center">
        {connected ? (
          <ConnectedState lifecycle={lifecycle} label={label} />
        ) : (
          <button
            type="button"
            onClick={onSkip}
            className="text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            I don't use any of these →
          </button>
        )}
      </div>
    </div>
  );
}

function ToolRow({ id, status, onClick }: { id: string; status?: ToolStatus; onClick: () => void }) {
  const def = CONNECTORS[id];
  if (!def) return null;
  const connecting = status === "connecting";
  const connected = status === "connected";

  if (connected) {
    return (
      <div className="flex items-center gap-3 bg-[#caa800]/[0.04] px-3 py-2.5">
        <ConnectorMark id={id} size={22} />
        <span className="flex-1 text-[13px] font-medium text-foreground">{def.label}</span>
        <span className="flex items-center gap-1 text-[12px] font-medium text-[#8a7400]">
          <CheckIcon size={13} weight="bold" aria-hidden />
          Connected
        </span>
      </div>
    );
  }

  if (connecting) {
    return (
      <div className="flex items-center gap-3 px-3 py-2.5">
        <ConnectorMark id={id} size={22} />
        <span className="flex-1 text-[13px] font-medium text-foreground">{def.label}</span>
        <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <CircleNotchIcon size={13} weight="bold" className="animate-spin" aria-hidden />
          Connecting…
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Connect ${def.label}`}
      className="group flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/30"
    >
      <ConnectorMark id={id} size={22} />
      <span className="flex-1 text-[13px] font-medium text-foreground">{def.label}</span>
      <span className="flex items-center gap-1 rounded-full border-[0.5px] border-border bg-background px-2.5 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors group-hover:border-foreground/25 group-hover:bg-foreground/[0.04] group-hover:text-foreground">
        Connect
        <ArrowRightIcon
          size={11}
          weight="bold"
          className="transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </span>
    </button>
  );
}

function ConnectedState({ lifecycle, label }: { lifecycle: SectionLifecycle; label: string }) {
  const live = lifecycle === "live";
  return (
    <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
      <SparkleIcon
        size={13}
        weight="fill"
        className={live ? "text-emerald-500" : "animate-pulse text-[#caa800]"}
        aria-hidden
      />
      {live ? `${label} is in your brief below.` : `Scanning your ${label.toLowerCase()}…`}
    </span>
  );
}

function NavArrow({ dir, disabled, onClick }: { dir: "prev" | "next"; disabled: boolean; onClick: () => void }) {
  const Icon = dir === "prev" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={dir === "prev" ? "Previous category" : "Next category"}
      className="flex h-7 w-7 items-center justify-center rounded-full border-[0.5px] border-border text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
    >
      <Icon size={13} weight="bold" aria-hidden />
    </button>
  );
}
