// proto #57 (never merged). The round's questions and which option of each is on screen: `?variant=1A.2B`.
// Without `?variant` the Board is today's and the switcher is not rendered.
import { useSyncExternalStore } from "react";

export const QUESTIONS = [
  { n: 1, label: "Columns", about: "where untriaged Cards (Inbox today) go once Backlog is the first column", options: { A: "Inbox group", B: "Inbox view", C: "One Backlog" } },
  { n: 2, label: "Todo", about: "what a move into Todo does", options: { A: "Hand on move", B: "Stage, then start" } },
] as const;

export type Letter = "A" | "B" | "C";
export interface Variant {
  on: boolean;
  columns: Letter;
  todo: Letter;
  /** 1B: the Inbox view is open instead of the Board */
  inbox: boolean;
  bar: boolean;
}

const KEYS = ["columns", "todo"] as const;
let cache: { search: string; v: Variant } | null = null;

function read(): Variant {
  const search = typeof location === "undefined" ? "" : location.search;
  if (cache?.search === search) return cache.v;
  const q = new URLSearchParams(search);
  const raw = q.get("variant");
  const v: Variant = { on: raw !== null, columns: "A", todo: "B", inbox: q.get("inbox") === "1", bar: q.get("bar") !== "0" };
  for (const m of (raw ?? "").matchAll(/([1-2])([A-C])/g)) v[KEYS[Number(m[1]) - 1]!] = m[2] as Letter;
  if (v.columns !== "B") v.inbox = false;
  cache = { search, v };
  return v;
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
if (typeof window !== "undefined") {
  window.addEventListener("popstate", emit);
  // routing.ts rewrites the URL through the History API: the switcher follows it
  for (const fn of ["pushState", "replaceState"] as const) {
    const orig = history[fn].bind(history);
    history[fn] = (...args: Parameters<History["pushState"]>) => {
      orig(...args);
      emit();
    };
  }
}

export const useVariant = (): Variant => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), read);
export const variantNow = read;

function setParams(edit: (q: URLSearchParams) => void) {
  const q = new URLSearchParams(location.search);
  edit(q);
  history.replaceState(null, "", `${location.pathname}?${q.toString().replace(/%2F/gi, "/").replace(/%2C/gi, ",")}`);
}

export function setVariant(n: number, letter: string) {
  const v = read();
  const next = KEYS.map((k, i) => `${i + 1}${i + 1 === n ? letter : v[k]}`).join(".");
  setParams((q) => {
    q.set("variant", next);
    if (n === 1 && letter !== "B") q.delete("inbox");
  });
}

export const setInboxView = (on: boolean) => setParams((q) => (on ? q.set("inbox", "1") : q.delete("inbox")));

// ---- local-only status moves (the prototype writes nothing to GitHub or the fixture server) ----
let moved: Record<string, string> = {};
const movedListeners = new Set<() => void>();
export const useMoved = () => useSyncExternalStore((l) => (movedListeners.add(l), () => movedListeners.delete(l)), () => moved);
export const movedNow = () => moved;
export function setMoved(keys: string[], status: string | null) {
  moved = { ...moved };
  for (const k of keys) {
    if (status === null) delete moved[k];
    else moved[k] = status;
  }
  movedListeners.forEach((l) => l());
}
