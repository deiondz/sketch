/**
 * A project's **build wiring** — the repo, the Claude Code runners (machines),
 * and where build updates post. This lives on the *project* (a first-class thing
 * with its own repo + machine links), and Sketch acts with that context when it
 * builds. Runners are *registered from each machine*, never typed here.
 *
 * {@link ProjectBuildCard} renders the four-input readiness gate on the project
 * page; {@link buildReadiness} is the shared "is this ready to build?" check.
 */
import type { ForgeSetup } from "@/lib/agents-types";
import { CheckCircleIcon, CircleDashedIcon, GithubLogoIcon } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";

/** Ready only when repo + ≥1 runner + post-to are set. */
export function buildReadiness(setup: ForgeSetup | undefined) {
  const checks = [
    { key: "Repo", ok: Boolean(setup?.repo) },
    { key: "Runner", ok: (setup?.runners.length ?? 0) > 0 },
    { key: "Post-to", ok: Boolean(setup?.postTo) },
  ];
  return { ready: checks.every((c) => c.ok), missing: checks.filter((c) => !c.ok).map((c) => c.key) };
}

function ReadinessPill({ setup }: { setup: ForgeSetup | undefined }) {
  const { ready, missing } = buildReadiness(setup);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.07em]",
        ready
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
          : "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]",
      )}
    >
      {ready ? "Ready" : `Needs ${missing.join(" · ")}`}
    </span>
  );
}

/** The project-page setup card — the four inputs that let Sketch build here. */
export function ProjectBuildCard({ setup, projectName }: { setup: ForgeSetup; projectName: string }) {
  const { ready } = buildReadiness(setup);
  return (
    <div className="rounded-xl border-[0.5px] border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border/50 px-4 py-3">
        <span aria-hidden className="text-[15px]">
          💻
        </span>
        <span className="text-[13px] font-semibold text-foreground">Build · code</span>
        <span className="ml-auto">
          <ReadinessPill setup={setup} />
        </span>
      </div>

      <dl className="flex flex-col divide-y divide-border/50">
        <SetupRow label="Project" met>
          <span className="text-foreground/85">{projectName}</span>
        </SetupRow>

        <SetupRow label="GitHub repo" met={Boolean(setup.repo)}>
          {setup.repo ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-foreground/85">
              <GithubLogoIcon size={13} weight="fill" aria-hidden />
              {setup.repo}
            </span>
          ) : (
            <ConfigStub>Link a repo — paste here or tell Sketch "the repo for {projectName} is …"</ConfigStub>
          )}
        </SetupRow>

        <SetupRow label="Claude Code runners" met={setup.runners.length > 0}>
          {setup.runners.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {setup.runners.map((runner) => (
                <li key={runner.machine} className="flex items-center gap-2 text-[12px]">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      runner.online ? "bg-emerald-500" : "bg-muted-foreground/30",
                    )}
                  />
                  <span className="font-medium text-foreground/85">{runner.machine}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{runner.path}</span>
                  {runner.kind === "cloud" ? (
                    <span className="rounded-full bg-sky-500/15 px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.06em] text-sky-700 dark:text-sky-400">
                      cloud
                    </span>
                  ) : null}
                  {runner.isDefault ? (
                    <span className="rounded-full bg-muted px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      default
                    </span>
                  ) : null}
                </li>
              ))}
              <li className="mt-0.5 text-[11px] text-muted-foreground/70">
                Local machines register via the desktop adapter; cloud cowork runs with no local machine.
              </li>
            </ul>
          ) : (
            <ConfigStub>
              No machine registered yet — run the Sketch adapter on a machine that has this repo cloned.
            </ConfigStub>
          )}
        </SetupRow>

        <SetupRow label="Post updates to" met={Boolean(setup.postTo)}>
          {setup.postTo ? (
            <span className="text-foreground/85">{setup.postTo}</span>
          ) : (
            <ConfigStub>Choose a channel/thread — defaults to this project's channel, via Sketch.</ConfigStub>
          )}
        </SetupRow>
      </dl>

      <p className="border-t border-border/50 px-4 py-2.5 text-[11.5px] text-muted-foreground">
        {ready
          ? "Wired. After the next build review, Sketch diffs shipped-vs-promised and dispatches Claude Code on the default runner."
          : "Once all set, Sketch can build here — it wakes on the next build review or meeting."}
      </p>
    </div>
  );
}

function SetupRow({ label, met, children }: { label: string; met: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:gap-3">
      <dt className="flex w-[150px] shrink-0 items-center gap-1.5 sm:pt-0.5">
        {met ? (
          <CheckCircleIcon size={14} weight="fill" aria-hidden className="text-emerald-500" />
        ) : (
          <CircleDashedIcon size={14} aria-hidden className="text-muted-foreground/40" />
        )}
        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/70">{label}</span>
      </dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

function ConfigStub({ children }: { children: React.ReactNode }) {
  return (
    <button
      type="button"
      className="text-left text-[12px] italic text-muted-foreground/70 underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
    >
      {children}
    </button>
  );
}
