import { useHomeDiscovery } from "@/lib/home-discovery";
/**
 * ConnectModal — the day-0 "Set up your Org Brain" flow, as a focused modal.
 *
 * Opens automatically on day-0 (driven by {@link useHomeDiscovery} `connectOpen`)
 * and is re-openable from the bottom tray's "Apps" step to finish partial KG
 * setup. Two phases:
 *   1. Intro — "Let's set up your Org Brain": what it enables + a peek at the
 *      payoff, with a guilt-free exit ("I'll do this later").
 *   2. Steps — the embedded {@link ConnectStepper}: connect some or all of the 5
 *      KG categories. Closing (finish / skip / X / backdrop / Esc) hands off to
 *      the populated day-1 home; whatever's left lives in the bottom tray.
 *
 * Resume (reopened with something already connected) skips the intro and lands
 * straight on the steps.
 *
 * Org Brain = the entity graph the connectors feed. Channels (Slack/WhatsApp)
 * are deliberately NOT here — they're the bottom tray's "Platforms" step.
 */
import { ArrowRightIcon, SparkleIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { BriefFlashCards } from "./brief-flash-cards";
import { ConnectStepper } from "./connect-stepper";

const ENABLES = [
  "One timeline per person — email, meetings, and CRM, deduped.",
  "A brief that assembles itself every morning.",
  "Drafts and reminders on top, so nothing slips.",
];

export function ConnectModal() {
  const { connectOpen, connectedCount, finishFlow } = useHomeDiscovery();
  const [started, setStarted] = useState(false);

  // On (re)open: skip the intro when resuming with something already connected.
  useEffect(() => {
    if (connectOpen) setStarted(connectedCount > 0);
  }, [connectOpen, connectedCount]);

  useEffect(() => {
    if (!connectOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finishFlow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connectOpen, finishFlow]);

  if (!connectOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close setup"
        onClick={finishFlow}
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
      />
      {/* biome-ignore lint/a11y/useSemanticElements: custom overlay with backdrop-click + Esc handling, not a native <dialog> */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Set up your Org Brain"
        className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto rounded-[16px] border border-border bg-background p-6 shadow-2xl"
      >
        <button
          type="button"
          onClick={finishFlow}
          aria-label="Close"
          className="absolute right-3.5 top-3.5 flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <XIcon size={15} weight="bold" aria-hidden />
        </button>

        {started ? (
          <div className="pt-1">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Org Brain</p>
            <h2 className="mt-1.5 mb-4 text-[17px] font-semibold text-foreground">Connect your context</h2>
            <ConnectStepper embedded />
          </div>
        ) : (
          <Intro onStart={() => setStarted(true)} onSkip={finishFlow} />
        )}
      </div>
    </div>
  );
}

function Intro({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  return (
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted-foreground">Get started</p>
      <h2 className="mt-2 text-[22px] font-medium leading-[1.12] tracking-[-0.01em] text-foreground">
        Let's set up your Org Brain
      </h2>
      <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-muted-foreground">
        Connect the tools your work already lives in. Sketch reads across them and builds a shared brain — a single,
        living picture of your people, companies, and work.
      </p>

      <ul className="mt-3 flex flex-col gap-1.5">
        {ENABLES.map((line) => (
          <li key={line} className="flex items-start gap-2 text-[12.5px] leading-relaxed text-foreground">
            <SparkleIcon size={13} weight="fill" className="mt-0.5 shrink-0 text-[#caa800]" aria-hidden />
            {line}
          </li>
        ))}
      </ul>

      <BriefFlashCards compact />

      <div className="mt-5 flex items-center gap-3">
        <button
          type="button"
          onClick={onStart}
          className="group flex items-center gap-1.5 rounded-full bg-[#FEED01] px-4 py-2 text-[13px] font-medium text-[#412402] transition-all hover:bg-[#FEED01]/85"
        >
          Get started
          <ArrowRightIcon
            size={13}
            weight="bold"
            className="transition-transform group-hover:translate-x-0.5"
            aria-hidden
          />
        </button>
        <button
          type="button"
          onClick={onSkip}
          className="text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          I'll do this later
        </button>
      </div>
    </div>
  );
}
