/**
 * The **activation modal** — how you spin up a new agent under a fleet role
 * (a new Scout surface, a new Echo line, Atlas on a project).
 *
 * Follows the house "add anything" pattern (see `add-integration-dialog.tsx`): a
 * single Dialog whose body swaps on a `step` discriminated union, rows that read
 * like the integration catalog, no numbered stepper. Picking a shape *is* the
 * activation — the shape writes the agent's brief, tools and skills, so the modal
 * goes straight from pick → live. Tuning happens later in the agent's Config.
 */
import { ACTIVATION_SHAPES, type ActivationShape, FLEET_NOUN } from "@/lib/agents-fleet";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sketch/ui/components/dialog";
import { useState } from "react";

type Step = { kind: "pick" } | { kind: "live"; shape: ActivationShape };

export function ActivateDialog({
  roleId,
  roleName,
  open,
  onOpenChange,
}: {
  roleId: string;
  roleName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const shapes = ACTIVATION_SHAPES[roleId] ?? [];
  const noun = FLEET_NOUN[roleId];

  function close() {
    onOpenChange(false);
    setStep({ kind: "pick" });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        {step.kind === "pick" ? (
          <>
            <DialogHeader>
              <DialogTitle>{noun?.addLabel ?? `New ${roleName}`}</DialogTitle>
              <DialogDescription>
                Pick a shape — {roleName} writes its own brief and starts. You can tune it later.
              </DialogDescription>
            </DialogHeader>

            <div className="-mx-6 max-h-[55vh] space-y-1 overflow-y-auto px-6 py-1">
              {shapes.map((shape) => (
                <ShapeRow key={shape.id} shape={shape} onPick={() => setStep({ kind: "live", shape })} />
              ))}
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-3">
                <span className="flex size-8 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/40">
                  <CheckIcon size={16} weight="bold" className="text-emerald-600 dark:text-emerald-400" />
                </span>
                {step.shape.label} is live
              </DialogTitle>
              <DialogDescription>
                It's running with a brief written for {step.shape.label.toLowerCase()}. Open it to adjust tools, skills,
                or how freely it acts.
              </DialogDescription>
            </DialogHeader>

            <DialogFooter className="gap-2 sm:justify-end">
              <button
                type="button"
                onClick={close}
                className="rounded-full border-[0.5px] border-border px-4 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              >
                Done
              </button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ShapeRow({ shape, onPick }: { shape: ActivationShape; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-[12px] font-bold text-muted-foreground">
        {shape.token}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{shape.label}</p>
        <p className="truncate text-[11.5px] text-muted-foreground">{shape.description}</p>
      </div>
      {shape.needs ? (
        <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/60 group-hover:hidden">
          {shape.needs}
        </span>
      ) : null}
      <span className="hidden shrink-0 items-center gap-1 rounded-full bg-foreground px-2.5 py-1 text-[11.5px] font-medium text-background group-hover:inline-flex">
        <PlusIcon size={11} weight="bold" aria-hidden />
        Activate
      </span>
    </button>
  );
}
