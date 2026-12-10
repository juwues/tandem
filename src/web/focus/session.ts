// One visit to Focus: where it is (start, an ask, the end), what was sent in it (the receipt) and which asks are being written right
// now. Web state only, in memory; it starts over whenever Focus is left. The one thing kept is when Focus was last left
// (`tandem.focus.left` in localStorage), so the next visit can say what is new since then.
import { create } from "zustand";
import { feedbackComment, type Feedback } from "../../core/answer.ts";
import { kindOf, type Kind } from "../../core/ask.ts";
import { NO_RUN, type Card } from "../../core/types.ts";
import { VERDICTS, type SendVia } from "../feedback/answers.ts";
import { markSeen } from "../seen.ts";
import { currentCards, useStore, type Fold, type Given, type PushResult } from "../store.ts";

export const LEFT_KEY = "tandem.focus.left";

/** One line of the receipt: a Card answered in this Focus with the comment that was written, or a Look marked Seen (`comment` null). */
export interface ReceiptEntry {
  key: string;
  title: string;
  repo: string;
  number: number;
  kind: Kind;
  comment: string | null;
  /** what the answer set off, in a few words */
  effect: string;
  /** why no Push went out for this answer (it is on GitHub, but no coordinator was told), or null when it was pushed or nothing was written (#64) */
  unpushed: string | null;
}

export type Stage = "start" | "ask" | "end";

interface Session {
  stage: Stage;
  /** when Focus was last left before this visit (ISO), or null on the first visit */
  since: string | null;
  /** the Card details drawer is open */
  details: boolean;
  /** card key -> the note (or a round's comment) is open: options only pick, the Send bar sends */
  noting: Record<string, boolean>;
  /** card key -> the Card as it was when its send started: the ask stays on screen until the write is through */
  sending: Record<string, Card>;
  /** card key -> the last send from its cover did not go through (the reason is the store's `failures`): its Send bar says so and offers Send again. Another write's failure on that Card (accepting agent decisions in the drawer) is not the cover's */
  failed: Record<string, boolean>;
  /** where the ask on screen sits in the queue (the last known place once it has left it): j / k and the arrows step from here */
  at: number;
  receipt: ReceiptEntry[];
  setStage: (stage: Stage) => void;
  setDetails: (open: boolean, fold?: Fold) => void;
  setNoting: (key: string, on: boolean) => void;
}

const NO_NOTES: Record<string, boolean> = {};
const NO_SENDS: Record<string, Card> = {};
const NO_RECEIPT: ReceiptEntry[] = [];

const readLeft = (): string | null => {
  try {
    const v = localStorage.getItem(LEFT_KEY);
    return v && !Number.isNaN(Date.parse(v)) ? v : null;
  } catch {
    return null;
  }
};

const fresh = () => ({ stage: "start" as Stage, since: readLeft(), details: false, noting: NO_NOTES, sending: NO_SENDS, failed: NO_NOTES, at: 0, receipt: NO_RECEIPT });

export const useFocus = create<Session>((set) => ({
  ...fresh(),
  setStage: (stage) => set({ stage }),
  setDetails: (details, fold) => {
    // the drawer is the Card sheet without its ask (that is on the cover); a fold asked for opens in it
    const s = useStore.getState();
    if (details && fold && s.selected) s.requestFold(s.selected, fold);
    set({ details });
  },
  setNoting: (key, on) =>
    set((s) => {
      if (!!s.noting[key] === on) return {};
      const { [key]: _, ...rest } = s.noting;
      return { noting: on ? { ...rest, [key]: true } : Object.keys(rest).length ? rest : NO_NOTES };
    }),
}));

// Focus goes on and off in the app's store (the key `f`, a view change, Esc). Going on starts a visit; going off ends it and keeps the time.
useStore.subscribe((s, was) => {
  if (s.focus === was.focus) return;
  if (!s.focus) {
    try {
      localStorage.setItem(LEFT_KEY, new Date().toISOString());
    } catch {}
  }
  useFocus.setState(fresh());
});

const receiptOf = (card: Card, comment: string | null, effect: string, unpushed: string | null = null): ReceiptEntry => ({ key: card.key, title: card.title, repo: card.repo, number: card.number, kind: kindOf(card) ?? "look", comment, effect, unpushed });

/** Why a written answer's Push did not go out, in the words of the toast ("Feedback given, not pushed: …"); null when it went out. */
export function unpushedWhy(card: Card, push: PushResult | null): string | null {
  if (!push) return "Push was off";
  if (push.delivered) return null;
  return push.reason === NO_RUN || !push.reason ? `${NO_RUN} for ${card.repo.split("/")[1]}` : push.reason;
}

/** The receipt's closing line: "The agents take it from here" only when every answer's Push went out (#64). */
export function receiptLine(receipt: ReceiptEntry[], counted: string) {
  const n = receipt.filter((r) => r.unpushed !== null).length;
  if (!n) return `${counted}. The agents take it from here.`;
  return `${counted}. ${n} not pushed: ${n === 1 ? "it waits" : "they wait"} on GitHub until a coordinator picks ${n === 1 ? "it" : "them"} up.`;
}

/** What an answer sets off, for the receipt. */
export function effectOf(f: Feedback): string {
  switch (f.action) {
    case "answer":
      return "The agent goes on with your answer";
    case "pr":
      return VERDICTS.find(([v]) => v === f.body.verdict)![2];
    case "round":
      return "The agent takes your reaction into the next step";
  }
}

/**
 * How Focus sends: one send per Card at a time (a second click or digit while the write runs does nothing), the ask held on screen
 * until the write is through, and the comment kept for the receipt once it is. The write itself is the usual one (`giveFeedback`).
 */
export const focusSend: SendVia = async (card, feedback, run) => {
  if (useFocus.getState().sending[card.key]) return false;
  const without = (m: Record<string, boolean>) => {
    const { [card.key]: _, ...rest } = m;
    return Object.keys(rest).length ? rest : NO_NOTES;
  };
  useFocus.setState((s) => ({ sending: { ...s.sending, [card.key]: card }, failed: without(s.failed) }));
  let given: Given = false;
  try {
    given = await run();
  } finally {
    const sent = !!given;
    useFocus.setState((s) => {
      const { [card.key]: _, ...rest } = s.sending;
      const on = useStore.getState().focus; // only a visit that is still on keeps the line: leaving Focus started a new session
      return {
        sending: Object.keys(rest).length ? rest : NO_SENDS,
        failed: !sent && on ? { ...s.failed, [card.key]: true } : s.failed,
        // every comment written is a line of its own: a Card answered twice in one visit (D1, then D2) shows both
        receipt: given && on ? [...s.receipt, receiptOf(card, feedbackComment(feedback), effectOf(feedback), unpushedWhy(card, given.push))] : s.receipt,
      };
    });
  }
  return !!given;
};

/** Mark the Look Seen from Focus: quiet (the next Card says it), and on the receipt once it is written. Nothing goes to GitHub. */
export async function focusSeen(card: Card) {
  await markSeen([card], true, { quiet: true });
  const now = currentCards({ ...useStore.getState(), repoFilter: null }).find((c) => c.key === card.key);
  if (!now?.seenAt || !useStore.getState().focus) return;
  const days = useStore.getState().board?.workflow.seenRetentionDays ?? 7;
  useFocus.setState((s) => ({ receipt: [...s.receipt.filter((r) => r.key !== card.key || r.comment !== null), receiptOf(card, null, `It leaves the Board ${days} days after it was Seen`)] }));
}
