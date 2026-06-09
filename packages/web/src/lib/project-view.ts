/**
 * Projects-surface view toggle — a frontend-only comparison harness, same spirit
 * as the nav-variant switcher. Flips the Projects
 * index *and* detail between **classic** (the original dense index + scroll
 * detail) and **streamlined** (the fresh-lens pass: lifecycle-spine index +
 * tabbed detail with a guided wiring flow) so the two can be compared live.
 *
 * Backed by a tiny external store (localStorage + subscribers) so no provider
 * plumbing is needed; the floating `ProjectViewSwitcher` flips it. Default is
 * `streamlined` — the new direction is what we want to evaluate first.
 */
import { useSyncExternalStore } from "react";

export type ProjectView = "classic" | "streamlined";

const KEY = "sketch.project.view";

function read(): ProjectView {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "classic" || v === "streamlined") return v;
  } catch {}
  return "streamlined";
}

let current: ProjectView = typeof window === "undefined" ? "streamlined" : read();
const subscribers = new Set<() => void>();

export function setProjectView(view: ProjectView): void {
  current = view;
  try {
    localStorage.setItem(KEY, view);
  } catch {}
  for (const fn of subscribers) fn();
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function useProjectView(): ProjectView {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => "streamlined" as ProjectView,
  );
}
