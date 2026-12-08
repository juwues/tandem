// proto #57 (never merged). Moves between Backlog and Todo, in the page only: nothing is written to GitHub or the fixture server.
import type { Card, Phase } from "../../core/types.ts";
import { showToast } from "../ui/Toast.tsx";
import { isUntriaged } from "./columns.ts";
import { movedNow, setMoved, variantNow } from "./variant.ts";

const name = (c: Card) => `${c.repo.split("/")[1]}#${c.number}`;
const who = (cards: Card[]) => (cards.length === 1 ? name(cards[0]!) : `${cards.length} Cards`);

/** Why a drop on `to` moves none of `cards` (null: it moves at least one), in the status-bound Board. */
export function protoDropBlocked(to: Phase, cards: Card[]): string | null {
  if (to === "UX Design" || to === "Build") return variantNow().todo === "A" ? "Agents move Cards here: drop on Todo to hand one over" : "Agents move Cards here: stage in Todo, then Start";
  if (to === "Done") return "Done follows the merged PR";
  if (to !== "Backlog" && to !== "Todo") return "Cannot move Cards here";
  const ok = movable(to, cards);
  if (ok.length) return null;
  if (to === "Todo" && cards.some((c) => c.fog)) return "Needs direction: set the direction first";
  if (to === "Todo" && cards.some((c) => c.onHold)) return "On hold: release it first";
  return cards.every((c) => c.phase === to && !isUntriaged(c)) ? `Already in ${to}` : "Only Backlog and Todo Cards move here";
}

const movable = (to: Phase, cards: Card[]) =>
  cards.filter((c) => {
    if (c.state === "closed" || (c.phase !== "Backlog" && c.phase !== "Todo" && c.phase !== "Inbox")) return false;
    if (to === "Todo") return c.phase !== "Todo" && !c.fog && !c.onHold;
    return c.phase !== "Backlog" || isUntriaged(c);
  });

export function protoDrop(to: Phase, cards: Card[]) {
  const ok = movable(to, cards);
  if (!ok.length) return;
  const keys = ok.map((c) => c.key);
  const before = Object.fromEntries(keys.map((k) => [k, movedNow()[k] ?? null]));
  setMoved(keys, to === "Todo" ? "Todo" : "Backlog");
  const undo = () => Object.entries(before).forEach(([k, s]) => setMoved([k], s));
  const hand = variantNow().todo === "A";
  const text =
    to === "Todo"
      ? hand
        ? `Handed ${who(ok)} to the coordinator`
        : `Staged ${who(ok)} in Todo`
      : ok.every((c) => c.phase === "Todo")
        ? hand
          ? `Took ${who(ok)} back to Backlog`
          : `Moved ${who(ok)} back to Backlog`
        : `Moved ${who(ok)} to Backlog (Specify)`;
  showToast({ text, undo });
}

/** 2B: the Todo column's Start: one Push (or one coordinator start) for every staged Card. */
export function startStaged(cards: Card[]) {
  const nums = cards.map((c) => `#${c.number}`).join(" ");
  showToast({ text: `Sent ${who(cards)} to the coordinator (${nums})` });
}
