/**
 * Sketch's **Chats** — the heart of the Sketch surface. Sketch is one always-on
 * assistant spread across many rooms; it's never *activated* anywhere, so there's
 * nothing to add here. Chats simply appear because Sketch is in those channels.
 *
 * This is a **read-only table**: each row shows what that room is about (its
 * knowledge-graph binding — "mostly about Meridian Partners") and how hard Sketch
 * leans in (model · responds · cap). Tuning happens in a **side drawer** off a
 * row, never inline — the table stays a calm overview.
 */
import type { GroupPolicy } from "@/lib/agents-types";
import { CaretRightIcon } from "@phosphor-icons/react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@sketch/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@sketch/ui/components/sheet";
import { cn } from "@sketch/ui/lib/utils";
import { useState } from "react";

type Model = GroupPolicy["model"];
type Responsiveness = GroupPolicy["responsiveness"];

const MODEL_OPTIONS: { value: Model; label: string; dot: string }[] = [
  { value: "opus", label: "Opus", dot: "bg-violet-500" },
  { value: "sonnet", label: "Sonnet", dot: "bg-sky-500" },
  { value: "haiku", label: "Haiku", dot: "bg-muted-foreground/50" },
];

const RESPONSIVENESS_OPTIONS: { value: Responsiveness; label: string; dot: string }[] = [
  { value: "all", label: "Every message", dot: "bg-emerald-500" },
  { value: "mentions", label: "Only @mentions", dot: "bg-amber-500" },
  { value: "off", label: "Muted", dot: "bg-muted-foreground/40" },
];

const CAP_OPTIONS = ["No cap", "20 / day", "40 / day", "80 / day"];

/** Normalize a mock cap string to one of {@link CAP_OPTIONS} ("no cap" → "No cap"). */
function normalizeCap(rateCap: string | undefined): string {
  if (!rateCap || rateCap.toLowerCase() === "no cap") return "No cap";
  return rateCap;
}

const modelOf = (m: Model) => MODEL_OPTIONS.find((o) => o.value === m) ?? MODEL_OPTIONS[1];
const respOf = (r: Responsiveness) => RESPONSIVENESS_OPTIONS.find((o) => o.value === r) ?? RESPONSIVENESS_OPTIONS[0];

export function SketchChats({ groups }: { groups: GroupPolicy[] }) {
  const [policies, setPolicies] = useState<GroupPolicy[]>(() =>
    groups.map((g) => ({ ...g, rateCap: normalizeCap(g.rateCap) })),
  );
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const open = openIdx != null ? policies[openIdx] : null;

  const commit = (idx: number, patch: Partial<GroupPolicy>) =>
    setPolicies((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));

  return (
    <div className="mt-6">
      <div className="mb-2 border-b border-border/60 pb-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Chats</span>
      </div>
      <p className="mb-3 text-[12px] leading-relaxed text-muted-foreground">
        The rooms Sketch is in — it's always on, never added here. Each row shows what the room is about and how hard
        Sketch leans in. Open one to tune its model or how it engages.
      </p>

      <div className="overflow-hidden rounded-xl border-[0.5px] border-border">
        <div className="flex items-center gap-3 border-b border-border/60 bg-muted/30 px-4 py-2">
          <span className="min-w-0 flex-1 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground/70">
            Chat
          </span>
          <span className="w-[64px] font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground/70">
            Model
          </span>
          <span className="w-[118px] font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground/70">
            Responds
          </span>
          <span className="w-[58px] font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground/70">Cap</span>
          <span className="w-[14px]" aria-hidden />
        </div>
        {policies.map((policy, i) => (
          <ChatRow key={policy.group} policy={policy} onOpen={() => setOpenIdx(i)} />
        ))}
      </div>

      <Sheet open={open != null} onOpenChange={(o) => !o && setOpenIdx(null)}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-[440px]">
          {open ? (
            <ChatConfigForm
              key={open.group}
              policy={open}
              onCancel={() => setOpenIdx(null)}
              onSave={(patch) => {
                if (openIdx != null) commit(openIdx, patch);
                setOpenIdx(null);
              }}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ChatRow({ policy, onOpen }: { policy: GroupPolicy; onOpen: () => void }) {
  const model = modelOf(policy.model);
  const resp = respOf(policy.responsiveness);
  const muted = policy.responsiveness === "off";

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex w-full items-center gap-3 border-b border-border/50 px-4 py-3 text-left transition-colors last:border-0 hover:bg-muted/40",
        policy.isDefault && "bg-muted/20",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={cn("text-[13px] font-semibold text-foreground", muted && "text-muted-foreground")}>
            {policy.group}
          </span>
          {policy.isDefault ? (
            <span className="rounded-full bg-foreground/[0.06] px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.07em] text-muted-foreground">
              default
            </span>
          ) : null}
        </div>
        {policy.discusses ? (
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            <span className="text-muted-foreground/60">Mostly about</span> {policy.discusses}
          </p>
        ) : policy.lastActivity ? (
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground/60">{policy.lastActivity}</p>
        ) : null}
      </div>

      <span className="flex w-[64px] items-center gap-1.5 text-[11.5px] text-foreground/85">
        <span className={cn("size-1.5 shrink-0 rounded-full", model.dot)} aria-hidden />
        {model.label}
      </span>
      <span className="flex w-[118px] items-center gap-1.5 text-[11.5px] text-foreground/85">
        <span className={cn("size-1.5 shrink-0 rounded-full", resp.dot)} aria-hidden />
        {resp.label}
      </span>
      <span className="w-[58px] text-[11.5px] text-muted-foreground">{normalizeCap(policy.rateCap)}</span>
      <CaretRightIcon size={13} aria-hidden className="w-[14px] shrink-0 text-muted-foreground/40" />
    </button>
  );
}

/** The side drawer — the one place a chat's policy is edited. */
function ChatConfigForm({
  policy,
  onCancel,
  onSave,
}: {
  policy: GroupPolicy;
  onCancel: () => void;
  onSave: (patch: Partial<GroupPolicy>) => void;
}) {
  const [model, setModel] = useState<Model>(policy.model);
  const [responds, setResponds] = useState<Responsiveness>(policy.responsiveness);
  const [cap, setCap] = useState(normalizeCap(policy.rateCap));

  return (
    <>
      <SheetHeader>
        <SheetTitle>{policy.group}</SheetTitle>
        <SheetDescription>How hard Sketch leans into this room.</SheetDescription>
      </SheetHeader>

      <div className="flex-1 space-y-4 px-4 py-3">
        {policy.discusses ? (
          <div className="rounded-lg border-[0.5px] border-border bg-muted/20 px-3.5 py-3">
            <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">Mostly about</p>
            <p className="mt-1 text-[13px] font-medium text-foreground">{policy.discusses}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground/70">
              Inferred from the knowledge graph — Sketch uses this as context here.
            </p>
          </div>
        ) : null}

        <Knob label="Model" hint="Bigger model for the rooms that need depth.">
          <Select value={model} onValueChange={(v) => setModel(v as Model)}>
            <SelectTrigger className="h-9 text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MODEL_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-[13px]">
                  <span className="flex items-center gap-2">
                    <span className={cn("size-1.5 rounded-full", o.dot)} aria-hidden />
                    {o.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Knob>

        <Knob label="Responds" hint="Answer everything, only when @mentioned, or stay muted.">
          <Select value={responds} onValueChange={(v) => setResponds(v as Responsiveness)}>
            <SelectTrigger className="h-9 text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RESPONSIVENESS_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-[13px]">
                  <span className="flex items-center gap-2">
                    <span className={cn("size-1.5 rounded-full", o.dot)} aria-hidden />
                    {o.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Knob>

        <Knob label="Message cap" hint="A daily budget for chatty or cost-sensitive rooms.">
          <Select value={cap} onValueChange={setCap}>
            <SelectTrigger className="h-9 text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CAP_OPTIONS.map((o) => (
                <SelectItem key={o} value={o} className="text-[13px]">
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Knob>
      </div>

      <SheetFooter className="flex-row justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border-[0.5px] border-border px-4 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave({ model, responsiveness: responds, rateCap: cap })}
          className="rounded-full bg-foreground px-4 py-1.5 text-[12px] font-medium text-background transition-opacity hover:opacity-90"
        >
          Save
        </button>
      </SheetFooter>
    </>
  );
}

function Knob({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-foreground">{label}</span>
      {children}
      <span className="text-[11px] leading-relaxed text-muted-foreground/70">{hint}</span>
    </div>
  );
}
