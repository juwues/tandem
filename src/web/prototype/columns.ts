// proto #57 (never merged). The Board's columns bound to GitHub's issue status: Backlog | Todo | UX Design | Build | Done.
// Read in the page from the Card's status and today's Phase; nothing here is written anywhere.
import { useMemo } from "react";
import { PHASES, type Card, type Phase } from "../../core/types.ts";
import { useMoved, useVariant, type Variant } from "./variant.ts";

export const STATUS_COLUMNS: Phase[] = ["Backlog", "Todo", "UX Design", "Build", "Done"];

/** Untriaged: what is the Inbox Phase today (the `inbox` label, no lane label, or needs direction). */
const untriagedKeys = new Set<string>();
export const isUntriaged = (c: Pick<Card, "key">) => untriagedKeys.has(c.key);

export function columnsOf(v: Variant): Phase[] {
  if (!v.on) return PHASES;
  return v.inbox ? ["Inbox"] : STATUS_COLUMNS;
}

/** The Cards as the variant shows them: open, not started work reads its column from the status (Todo, else Backlog). */
export function protoCards(cards: Card[], v: Variant, moved: Record<string, string>): Card[] {
  if (!v.on) return cards;
  const out: Card[] = [];
  for (const c of cards) {
    const status = moved[c.key] ?? c.status;
    if (c.phase === "UX Design" || c.phase === "Build" || c.phase === "Done") {
      out.push(c);
      continue;
    }
    // a Card moved into Todo is triaged by the move (it keeps its Next step, else specify, as a move to Backlog does today)
    const toTodo = status === "Todo" && !c.onHold;
    const untriaged = c.phase === "Inbox" && !(c.key in moved);
    if (untriaged) untriagedKeys.add(c.key);
    else untriagedKeys.delete(c.key);
    const nextStep = c.key in moved && !c.nextStep ? "specify" : c.nextStep;
    const card: Card = { ...c, status, nextStep, handed: toTodo, labels: toTodo ? c.labels.filter((l) => l !== "inbox") : c.labels, phase: toTodo ? "Todo" : "Backlog" };
    if (v.columns === "B") {
      if (v.inbox !== untriaged) continue; // the Inbox view holds the untriaged Cards, the Board the rest
      if (untriaged) card.phase = "Inbox";
    } else if (v.inbox) continue;
    out.push(card);
  }
  return out;
}

export function useProtoCards(cards: Card[]): Card[] {
  const v = useVariant();
  const moved = useMoved();
  return useMemo(() => protoCards(cards, v, moved), [cards, v, moved]);
}

/** 1B: how many Cards wait in the Inbox view (for the sidebar). */
export const inboxCount = (cards: Card[]) => cards.filter((c) => c.state === "open" && c.phase === "Inbox").length;
