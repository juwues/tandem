// Triage actions on Cards (brief jobs 7 and 8). Pure: which labels an action writes, which Cards it applies to,
// and how a Card looks right after the write (optimistic). The UI (buttons, keys, palette, bulk) only calls this.
import { holdsOf, inboxOf, phaseOf, nextStepOf, priorityOf } from "./card.ts";
import { DEFAULT_WORKFLOW, type WorkflowConfig } from "./config.ts";
import { NO_RUN, type Card, type NextStep, type RawIssue } from "./types.ts";

export type TriageAction =
  | { kind: "next"; step: NextStep }
  | { kind: "hold" }
  | { kind: "hand" }
  | { kind: "fog" };

export interface LabelChange {
  add: string[];
  remove: string[];
  /** the native issue status to set with the labels: the workflow's `stagedStatus` on a move to Todo, `unstagedStatus` on a move out of it (#57) */
  status?: string;
}

const laneLabels = (cfg: WorkflowConfig) => Object.keys(cfg.nextStep);
const laneOf = (step: NextStep, cfg: WorkflowConfig) => Object.entries(cfg.nextStep).find(([, s]) => s === step)?.[0] ?? null;

/** A staged Card (status Todo, also one on hold that reads as Backlog) moved to Backlog or Inbox: the write takes its status back to Backlog (#57). */
const unstage = (card: Card, change: LabelChange, cfg: WorkflowConfig): LabelChange => (card.status === cfg.stagedStatus ? { ...change, status: cfg.unstagedStatus } : change);

/**
 * Why an action does not apply to a Card, or null when it does. `cfg` names the hold label that stops every stage start
 * (agent-workflow docs/contract.md, `on-hold`); a caller without the Board's config gets the default's.
 */
export function skipReason(action: TriageAction, card: Card, cfg: Pick<WorkflowConfig, "holdLabel"> = DEFAULT_WORKFLOW): string | null {
  if (card.state === "closed" || card.phase === "Done") return "Done";
  if (action.kind === "hold") return null;
  // the mark is set in the Inbox group; it is cleared wherever it is
  if (action.kind === "fog") return card.inbox || card.fog ? null : card.phase;
  if (card.phase !== "Backlog" && card.phase !== "Todo") return card.phase;
  if (action.kind === "hand") {
    if (card.fog) return "needs direction";
    // no stage starts on an on-hold issue: the workflow would refuse the start this hand-over pushes. The merge holds do not stop one
    if (card.labels.includes(cfg.holdLabel)) return "on hold";
    if (!card.nextStep) return "no Next step";
    if (card.waiting) return "waiting on you";
  }
  return null;
}

/** Labels one action adds and removes on one Card. `release` only matters for hold (toggle direction). */
export function triageLabels(action: TriageAction, card: Card, cfg: WorkflowConfig, release = card.labels.includes(action.kind === "fog" ? cfg.fogLabel : cfg.holdLabel)): LabelChange {
  const has = (l: string) => card.labels.includes(l);
  switch (action.kind) {
    case "next": {
      const lane = laneOf(action.step, cfg);
      if (!lane) return { add: [], remove: [] };
      const drop = [...laneLabels(cfg).filter((l) => l !== lane), ...inboxLabels(cfg), cfg.fogLabel].filter(has);
      return { add: has(lane) ? [] : [lane], remove: drop };
    }
    case "hold":
      return release ? { add: [], remove: [cfg.holdLabel].filter(has) } : { add: has(cfg.holdLabel) ? [] : [cfg.holdLabel], remove: [] };
    case "hand":
      return { add: [], remove: [] };
    case "fog":
      return release ? { add: [], remove: [cfg.fogLabel].filter(has) } : { add: has(cfg.fogLabel) ? [] : [cfg.fogLabel], remove: [] };
  }
}

export interface Step {
  card: Card;
  change: LabelChange;
}

export interface Plan {
  steps: Step[];
  /** applicable but nothing to write (already there) */
  unchanged: Card[];
  skipped: { card: Card; reason: string }[];
}

/** Apply an action to a set of Cards. Hold and fog are toggles for the set: release only when every target is held. */
export function planTriage(action: TriageAction, cards: Card[], cfg: WorkflowConfig): Plan {
  const plan: Plan = { steps: [], unchanged: [], skipped: [] };
  const ok: Card[] = [];
  for (const card of cards) {
    const reason = skipReason(action, card, cfg);
    if (reason) plan.skipped.push({ card, reason });
    else ok.push(card);
  }
  const toggled = action.kind === "fog" ? cfg.fogLabel : cfg.holdLabel;
  const release = ok.length > 0 && ok.every((c) => c.labels.includes(toggled));
  for (const card of ok) {
    const change = triageLabels(action, card, cfg, release);
    // a Next step, a hold or a fog mark is no move: a staged Card keeps its status (a hold shows it in Backlog until it is released, #57)
    if (action.kind === "hand" || change.add.length || change.remove.length) plan.steps.push({ card, change });
    else plan.unchanged.push(card);
  }
  return plan;
}

/** The Card as it will look once `change` is written. */
export function relabel(card: Card, change: LabelChange, cfg: WorkflowConfig): Partial<Card> {
  const labels = [...new Set([...card.labels.filter((l) => !change.remove.includes(l)), ...change.add])];
  const status = change.status ?? card.status;
  const stub = { state: card.state, stateReason: null, labels, status } as RawIssue;
  const phase = phaseOf(stub, card.pullRequest, cfg);
  const { onHold, mergeHeld } = holdsOf(labels, cfg);
  const nextStep = nextStepOf(labels, cfg);
  return {
    labels,
    status,
    phase,
    inbox: inboxOf({ phase, labels, nextStep }, cfg),
    nextStep,
    onHold,
    mergeHeld,
    priority: priorityOf(labels, cfg),
    fog: labels.includes(cfg.fogLabel),
  };
}

// ---- Moving Cards: Backlog, Todo and the Inbox group (a person's moves; agents and PR state own the other Phases, #57) ----

/** The Next step a Card gets when it moves to Backlog or Todo without one. */
export const DEFAULT_MOVE_STEP: NextStep = "specify";

/** Backlog (triage, or unstage a Todo Card), Todo (stage) and Inbox (back to the untriaged group, `i`). */
export type MoveTarget = "Backlog" | "Todo" | "Inbox";

/** The label a move to Inbox writes, from the config (never a literal label in UI code). */
export function inboxLabel(cfg: WorkflowConfig): string | null {
  return cfg.inboxLabels[0] ?? null;
}

/** Every label that keeps a Card in the Inbox group: a Card leaves it only when all of them are gone. */
export function inboxLabels(cfg: WorkflowConfig): string[] {
  return cfg.inboxLabels;
}

export interface MovePlan {
  steps: Step[];
  /** already in the target with the wanted Next step */
  same: Card[];
  skipped: { card: Card; reason: string }[];
}

/** Why a Card cannot be staged in Todo, said as the refusal (#57), or null. */
function stageRefusal(card: Card, cfg: WorkflowConfig): string | null {
  if (card.fog) return "needs direction: set the direction first";
  if (card.labels.includes(cfg.holdLabel)) return "on hold: release it first";
  return null;
}

/**
 * Move `cards` to Backlog, Todo or Inbox. A Card from the Inbox group is triaged on the way (its own Next step, else `step`, else
 * specify; `step` overrides for all); Todo writes the staged status, a move out of Todo the unstaged one. Nothing is sent.
 */
export function planMove(cards: Card[], to: MoveTarget, cfg: WorkflowConfig, step?: NextStep): MovePlan {
  const plan: MovePlan = { steps: [], same: [], skipped: [] };
  const inbox = inboxLabel(cfg);
  for (const card of cards) {
    if (card.state === "closed" || (card.phase !== "Backlog" && card.phase !== "Todo")) {
      plan.skipped.push({ card, reason: card.state === "closed" ? "Done" : card.phase });
      continue;
    }
    if (to === "Inbox") {
      if (card.inbox) plan.same.push(card);
      else if (!inbox) plan.skipped.push({ card, reason: "no Inbox label in the workflow" });
      else plan.steps.push({ card, change: unstage(card, { add: card.labels.includes(inbox) ? [] : [inbox], remove: card.labels.filter((l) => laneLabels(cfg).includes(l)) }, cfg) });
      continue;
    }
    if (to === "Todo") {
      const why = stageRefusal(card, cfg);
      if (why) {
        plan.skipped.push({ card, reason: why });
        continue;
      }
    } else if (card.fog) {
      plan.skipped.push({ card, reason: "needs direction" });
      continue;
    }
    const s = step ?? card.nextStep ?? DEFAULT_MOVE_STEP;
    if (!laneOf(s, cfg)) {
      plan.skipped.push({ card, reason: `no lane label for ${s}` });
      continue;
    }
    const labels = triageLabels({ kind: "next", step: s }, card, cfg);
    const change: LabelChange = to === "Todo" ? (card.phase === "Todo" ? labels : { ...labels, status: cfg.stagedStatus }) : unstage(card, labels, cfg);
    if (!change.add.length && !change.remove.length && change.status === undefined) plan.same.push(card);
    else plan.steps.push({ card, change });
  }
  return plan;
}

/** The change that takes `change` back (Undo): the labels, and the status the Card had (the unstaged one when it had none: a status cannot be cleared). */
export const invertChange = (change: LabelChange, card?: Pick<Card, "status">, cfg?: Pick<WorkflowConfig, "unstagedStatus">): LabelChange => {
  const back: LabelChange = { add: change.remove, remove: change.add };
  if (change.status !== undefined && card && cfg) {
    const before = card.status ?? cfg.unstagedStatus;
    if (before !== change.status) back.status = before;
  }
  return back;
};

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Why a move does nothing, as one line: a single reason is said as it is ("On hold: release it first"), several are listed. */
export function moveRefusal(plan: MovePlan, to: MoveTarget): string {
  const reasons = [...new Set(plan.skipped.map((x) => x.reason))];
  if (!reasons.length) return `Already in ${to}`;
  return reasons.length === 1 && reasons[0]!.includes(":") ? cap(reasons[0]!) : `Not applicable: ${reasons.join(", ")}`;
}

/** The notice after a move: how many Cards went where (with the Next steps they got), what was skipped, already there, or failed. */
export function moveNotice(plan: MovePlan, to: MoveTarget, cfg: WorkflowConfig, failed: string[]): string {
  const done = plan.steps.length - failed.length;
  const steps = [...new Set(plan.steps.map((s) => relabel(s.card, s.change, cfg).nextStep).filter((n): n is NextStep => !!n))].map(cap);
  const who = plan.steps.length === 1 ? `${repoName(plan.steps[0]!.card)}#${plan.steps[0]!.card.number}` : `${done} ${done === 1 ? "Card" : "Cards"}`;
  const back = to === "Backlog" && plan.steps.length > 0 && plan.steps.every((s) => s.card.phase === "Todo");
  const verb =
    to === "Todo" ? `Staged ${who} in Todo` : back ? `Moved ${who} back to Backlog` : `Moved ${who} to ${to === "Backlog" && steps.length ? `${to} (${steps.join(", ")})` : to}`;
  const head = done > 0 ? verb : plan.same.length && !failed.length ? `Already in ${to}` : "Nothing moved";
  const parts = [head];
  if (plan.skipped.length) parts.push(`${plan.skipped.length} skipped (${[...new Set(plan.skipped.map((x) => x.reason))].join(", ")})`);
  if (plan.same.length && !head.startsWith("Already")) parts.push(`${plan.same.length} already in ${to}`);
  if (failed.length) parts.push(`${failed.length} failed: ${failed[0]}`);
  return parts.join(", ");
}

const repoName = (card: Card) => card.repo.split("/")[1]!;

/** A Card whose Push did not go out for another reason than `NO_RUN` (Orca unreachable, a send Orca did not take): starting a coordinator would not help. */
export interface Unreached {
  card: Card;
  reason: string;
}

/** The notice after "Hand to agent": what reached a coordinator, for which repos no coordinator chat is registered, which Pushes failed on Orca itself (`unreached`, with the first reason), and what failed. */
export function handNotice(handed: Card[], undelivered: Card[], failed: string[] = [], unreached: Unreached[] = []): string {
  const bad = failed.length ? `${failed.length} failed: ${failed[0]}` : "";
  if (!handed.length && !undelivered.length && !unreached.length) return failed.length === 1 ? `Failed: ${failed[0]}` : bad;
  const repos = [...new Set(undelivered.map((c) => repoName(c)))];
  const only = !handed.length && !undelivered.length; // the unreached Cards are all there is to say
  const parts: string[] = [];
  if (handed.length && !undelivered.length && !unreached.length) parts.push(`Handed to the coordinator · ${handed.length === 1 ? handed[0]!.nextStep : `${handed.length} Cards`}`);
  else if (handed.length) parts.push(`Handed ${handed.length} ${handed.length === 1 ? "Card" : "Cards"} to the coordinator`);
  if (undelivered.length) {
    const bare = !handed.length && !unreached.length && repos.length === 1 && undelivered.length === 1 && !failed.length;
    parts.push(bare ? `Not handed: ${NO_RUN} for ${repos[0]}` : `${parts.length ? "no" : "No"} coordinator chat registered for ${repos.join(", ")}`);
  }
  if (unreached.length) {
    const who = only && unreached.length === 1 ? "Not handed over" : `${unreached.length} ${unreached.length === 1 ? "Card" : "Cards"} not handed over`;
    parts.push(`${who} (${unreached[0]!.reason})`);
  }
  if (bad) parts.push(bad);
  return parts.join("; ");
}

/** The notice after "Start N" (#57): which Cards reached a coordinator, for which repos no coordinator chat is registered, which Pushes Orca did not take, what failed. */
export function sendNotice(sent: Card[], undelivered: Card[], failed: string[] = [], unreached: Unreached[] = []): string {
  const nums = (cs: Card[]) => cs.map((c) => `#${c.number}`).join(" ");
  const n = (k: number) => `${k} ${k === 1 ? "Card" : "Cards"}`;
  const parts: string[] = [];
  if (sent.length) parts.push(`Sent ${n(sent.length)} to the coordinator (${nums(sent)})`);
  if (undelivered.length) parts.push(`${n(undelivered.length)} not sent: ${NO_RUN} for ${[...new Set(undelivered.map(repoName))].join(", ")}`);
  if (unreached.length) parts.push(`${n(unreached.length)} not sent (${unreached[0]!.reason})`);
  if (failed.length) parts.push(`${failed.length} failed: ${failed[0]}`);
  return parts.join("; ") || "Nothing to send";
}

/** The notice after "Start coordinator": repos that started and repos that did not, with the first reason. */
export function startNotice(started: string[], failed: { repo: string; error: string }[]): string {
  const ok = started.length ? `Coordinator starting for ${started.join(", ")}` : "";
  if (!failed.length) return ok;
  const bad = `Could not start coordinator for ${failed.map((f) => f.repo).join(", ")}: ${failed[0]!.error}`;
  return ok ? `${ok}; ${bad}` : bad;
}

/** One coordinator start per repo, with every Card of that repo whose Push was not delivered. */
export function startRequests(cards: Card[]): { repo: string; numbers: number[] }[] {
  const byRepo = new Map<string, number[]>();
  for (const c of cards) byRepo.set(c.repo, [...(byRepo.get(c.repo) ?? []), c.number]);
  return [...byRepo].map(([repo, numbers]) => ({ repo, numbers }));
}
