/**
 * The shared **Skills** library — an agent's *external* know-how packs. Unlike
 * tools (internal, binary, a gate), skills are authored `SKILL.md` documents
 * from the shared catalog that teach the agent a domain: the Notion skill knows
 * your workspace's structure; the cold-email skill carries your playbook.
 *
 * So skills get the *prominent* treatment — named cards with a category and a
 * description, an "Add a skill" from the catalog, and "Author a skill" linking
 * to the full /skills editor. Tools feel like settings; skills feel like content.
 */
import type { AgentSkillRef } from "@/lib/agents-types";
import { categoryMeta, getCategoryLabel } from "@/lib/skills-data";
import { ArrowUpRightIcon, CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@sketch/ui/components/dialog";
import { cn } from "@sketch/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

export function AgentSkillsLibrary({ skills, catalog }: { skills: AgentSkillRef[]; catalog: AgentSkillRef[] }) {
  const [adding, setAdding] = useState(false);
  const activeIds = skills.map((s) => s.id);

  return (
    <>
      <div className="flex flex-col gap-2">
        {skills.map((skill) => (
          <SkillCard key={skill.id} skill={skill} />
        ))}
        {skills.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border py-6 text-center text-[12.5px] text-muted-foreground">
            No skills yet — add a know-how pack so this agent uses its tools well.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-1.5 rounded-full border-[0.5px] border-border px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
          >
            <PlusIcon size={13} weight="bold" aria-hidden />
            Add a skill
          </button>
          <Link
            to="/skills"
            className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Author a skill
            <ArrowUpRightIcon size={12} weight="bold" aria-hidden />
          </Link>
        </div>
      </div>
      <AgentSkillCatalogDialog open={adding} onClose={() => setAdding(false)} catalog={catalog} activeIds={activeIds} />
    </>
  );
}

function SkillCard({ skill }: { skill: AgentSkillRef }) {
  const meta = categoryMeta[skill.category];
  return (
    <div className="flex items-start gap-3 rounded-xl border-[0.5px] border-border bg-card px-4 py-3">
      <span
        aria-hidden
        className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-[15px]", meta.iconBg)}
      >
        {meta.iconEmoji}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[13px] font-medium text-foreground">{skill.name}</span>
          <span className="rounded-full bg-muted/50 px-1.5 py-[1px] font-mono text-[9px] uppercase tracking-[0.06em] text-muted-foreground">
            {getCategoryLabel(skill.category)}
          </span>
        </p>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">{skill.description}</p>
      </div>
    </div>
  );
}

function AgentSkillCatalogDialog({
  open,
  onClose,
  catalog,
  activeIds,
}: { open: boolean; onClose: () => void; catalog: AgentSkillRef[]; activeIds: string[] }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Add a skill</DialogTitle>
          <DialogDescription>
            Skills are shared know-how packs. Attach one to this agent, or author a new one from the Skills page.
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto py-1">
          {catalog.map((entry) => {
            const added = activeIds.includes(entry.id);
            const meta = categoryMeta[entry.category];
            return (
              <div
                key={entry.id}
                className="flex items-center gap-3 rounded-lg border-[0.5px] border-border px-3 py-2.5"
              >
                <span
                  aria-hidden
                  className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg text-[13px]", meta.iconBg)}
                >
                  {meta.iconEmoji}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-foreground">{entry.name}</p>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">{entry.description}</p>
                </div>
                {added ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-[3px] text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckIcon size={11} weight="bold" aria-hidden />
                    Added
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border-[0.5px] border-border px-2.5 py-[3px] text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                  >
                    <PlusIcon size={11} weight="bold" aria-hidden />
                    Add
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
