/**
 * Assign an agent to a project (the hire/deploy flow). Picking a role posts that
 * reusable role onto this project, scoped to its context — "Atlas-on-Helios". The
 * role's beat / toolbelt / escalation come pre-wired; you only set scope. A
 * "new role" branch defines a fresh teammate inline.
 *
 * Frontend-only: confirming closes the dialog. The backend seam binds the
 * project to the role (`channels.agent_user_id` / project routing) and, for a
 * new role, creates a `users` row (`type='agent'`).
 */
import type { AgentRole, Posting } from "@/lib/agents-types";
import { PlusIcon } from "@phosphor-icons/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sketch/ui/components/dialog";
import { Input } from "@sketch/ui/components/input";
import { Label } from "@sketch/ui/components/label";
import { cn } from "@sketch/ui/lib/utils";
import { useState } from "react";

export interface AssignTarget {
  projectId: string;
  projectName: string;
  team: Posting[];
}

export function AssignDialog({
  target,
  roles,
  onClose,
}: {
  target: AssignTarget | null;
  roles: AgentRole[];
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        {target ? <AssignForm target={target} roles={roles} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AssignForm({ target, roles, onClose }: { target: AssignTarget; roles: AgentRole[]; onClose: () => void }) {
  const assignable = roles.filter((r) => r.kind !== "chief" && !target.team.some((p) => p.roleId === r.id));
  const [selected, setSelected] = useState<string | null>(assignable[0]?.id ?? "new");
  const [scope, setScope] = useState("");
  const [newName, setNewName] = useState("");

  const isNew = selected === "new";
  const role = roles.find((r) => r.id === selected);
  const canConfirm = isNew ? newName.trim().length > 0 : Boolean(role);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Assign an agent</DialogTitle>
        <DialogDescription>
          Post a teammate onto <span className="font-medium text-foreground">{target.projectName}</span>. Sketch keeps
          manning it; the specialist runs its standing job here.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-3 py-1">
        <div className="flex flex-col gap-1.5">
          {assignable.map((r) => (
            <RoleOption
              key={r.id}
              glyph={r.glyph}
              name={r.name}
              tagline={r.tagline}
              selected={selected === r.id}
              onSelect={() => setSelected(r.id)}
            />
          ))}
          <RoleOption
            glyph="✦"
            name="New role"
            tagline="Define a fresh teammate from scratch"
            selected={isNew}
            onSelect={() => setSelected("new")}
          />
        </div>

        {isNew ? (
          <Field label="Name" hint="What you'll call this teammate.">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Pulse" />
          </Field>
        ) : role ? (
          <>
            <div className="rounded-lg border-[0.5px] border-border bg-muted/30 p-3">
              <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">Pre-wired</p>
              <dl className="mt-2 flex flex-col gap-1.5 text-[12px]">
                <PrewiredRow label="Beat" value={role.beat} />
                <PrewiredRow label="Toolbelt" value={role.toolbelt.join(" · ")} />
                <PrewiredRow label="Escalation" value={role.escalation} />
              </dl>
            </div>
            <Field label="Scope on this project" hint="What context to bind, e.g. a repo or an acts-as number.">
              <Input
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                placeholder="e.g. repo canvasx/mp-helios"
              />
            </Field>
          </>
        ) : null}
      </div>

      <DialogFooter>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full border-[0.5px] border-border px-4 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={!canConfirm}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#FEED01] px-4 py-1.5 text-[13px] font-medium text-[#412402] transition-colors hover:bg-[#FEED01]/85 disabled:opacity-50"
        >
          <PlusIcon size={13} weight="bold" aria-hidden />
          {isNew ? `Create & assign ${newName.trim() || "agent"}` : `Assign ${role?.name ?? "agent"}`}
        </button>
      </DialogFooter>
    </>
  );
}

function RoleOption({
  glyph,
  name,
  tagline,
  selected,
  onSelect,
}: {
  glyph: string;
  name: string;
  tagline: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
        selected ? "border-foreground/30 bg-muted/50" : "border-border hover:bg-muted/30",
      )}
    >
      <span aria-hidden className="text-[18px] leading-none">
        {glyph}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-foreground">{name}</span>
        <span className="block truncate text-[11.5px] text-muted-foreground">{tagline}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          "size-[14px] shrink-0 rounded-full border",
          selected ? "border-[5px] border-[#FEED01]" : "border-border",
        )}
      />
    </button>
  );
}

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-[12px] font-medium text-foreground">{label}</Label>
      {children}
      <p className="text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

function PrewiredRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-[64px] shrink-0 text-muted-foreground/70">{label}</dt>
      <dd className="min-w-0 flex-1 text-muted-foreground">{value}</dd>
    </div>
  );
}
