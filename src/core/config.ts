// Phase mapping is configuration, not code (brief "Board model"). Defaults mirror agent-workflow docs/contract.md, "Labels" and
// "Phases and statuses" (the status carries started work, the lane labels the rest); the developer's `~/.tandem/state.json` (key "workflow")
// overrides any field.
import type { NextStep, Phase } from "./types.ts";

export interface PhaseCondition {
  /** issue state; "closed" matches only completed issues (not "not planned") */
  state?: "open" | "closed";
  anyLabel?: string[];
  /** GitHub's native issue status, by name; an issue without a status never matches */
  anyStatus?: string[];
  /** an open pull request that closes the issue */
  openPr?: boolean;
  /** none of these labels (a held or fog Card is not staged in Todo, #57) */
  noLabel?: string[];
}

export interface PhaseRule {
  phase: Phase;
  when: PhaseCondition;
}

export interface WorkflowConfig {
  /** first match wins; a rule with an empty `when` is the fallback */
  phaseRules: PhaseRule[];
  /** lane label -> Next step */
  nextStep: Record<string, NextStep>;
  /** the Next step a Phase is itself doing: a Card there shows its Next step only when it differs (a Build Card still to specify) */
  phaseStep: Partial<Record<Phase, NextStep>>;
  /** labels that put a Backlog Card into the Inbox group (untriaged) by themselves; a Card without a Next step is there too (#57) */
  inboxLabels: string[];
  /** the native issue status that means "staged for pickup" (the Todo column, #57); Tandem sets it on a move to Todo and on "Hand to agent" */
  stagedStatus: string;
  /** the statuses that mean work has started: a hand-over that cannot be taken back (Start coordinator) leaves them alone */
  startedStatuses: string[];
  /** the status a staged Card goes back to when it is moved to Backlog, re-steered, or its Push did not arrive (a status cannot be cleared) */
  unstagedStatus: string;
  /** the hold labels: `holdLabel` (On hold: no stage starts, no merge) and the workflow's merge holds (Merge held: only the merge waits; docs/contract.md "Labels") */
  holdLabels: string[];
  /** the hold label Tandem itself sets and clears (the others belong to the workflow) */
  holdLabel: string;
  /** a Done Card needs a Look when it carries one of these, or went through UX Design */
  lookLabels: string[];
  /** label that marks agent decisions the user has not reviewed */
  agentDecidedLabel: string;
  needsDecisionLabel: string;
  /** fog (docs/contract.md "Labels"): the direction is open and the developer sets it, so the Card has no Next step and agents never start it */
  fogLabel: string;
  /** priority labels are `<prefix><n>` (1 highest), at most one per Card */
  priorityLabelPrefix: string;
  wayfinderMapLabel: string;
  /** an issue with a label starting with this is a wayfinder ticket: never a Card */
  wayfinderTicketPrefix: string;
  /** days a Seen Card stays on the Board */
  seenRetentionDays: number;
  /** an in-flight Card with no movement (GitHub update or log line) for this long counts as stuck */
  stuckAfterHours: number;
  /** how far back closed issues are fetched */
  closedLookbackDays: number;
  /** hours between two full fetches of a repo: the pass that drops issues GitHub no longer has (deleted, transferred, the repo recreated) */
  fullSyncHours: number;
  /** the slash command "Start coordinator" launches, followed by the Card numbers (`<command> #<n> …`); a renamed coordinator skill is this one field */
  coordinatorCommand: string;
}

/** Todo: staged for pickup, while it can be picked up (open, not held, not needing direction; #57) */
const TODO_RULE: PhaseRule = { phase: "Todo", when: { state: "open", anyStatus: ["Todo"], noLabel: ["on-hold", "needs-direction"] } };

/**
 * A sprint tracker is running work, not an untriaged Card: labelled `sprint`, no lane label and no status (agent-workflow reference/sprint.md,
 * "Start"). Its members carry `sprint` too, but a lane label and a status, so they stay where their status puts them (#57)
 */
export const SPRINT_TRACKER_RULE: PhaseRule = {
  phase: "Build",
  when: { anyLabel: ["sprint"], noLabel: ["needs-design", "needs-spec", "ready", "inbox"] },
};

export const DEFAULT_WORKFLOW: WorkflowConfig = {
  phaseRules: [
    { phase: "Done", when: { state: "closed" } },
    // the native issue status carries started work (#18, #44): "In progress" is UX Design in the design lane, else Build. An open
    // PR is Build. Todo is the staged column (#57); Backlog, no status or a repo without statuses read as Backlog (a repo without
    // statuses needs its own rules in `~/.tandem/state.json`, ADR 0006)
    { phase: "UX Design", when: { anyStatus: ["In progress"], anyLabel: ["needs-design"] } },
    { phase: "Build", when: { anyStatus: ["In progress", "In review"] } },
    { phase: "Build", when: { openPr: true } },
    TODO_RULE,
    SPRINT_TRACKER_RULE,
    { phase: "Backlog", when: {} },
  ],
  nextStep: { "needs-design": "design", "needs-spec": "specify", ready: "build" },
  phaseStep: { "UX Design": "design", Build: "build" },
  inboxLabels: ["inbox"],
  stagedStatus: "Todo",
  startedStatuses: ["In progress", "In review"],
  unstagedStatus: "Backlog",
  holdLabels: ["on-hold", "on-hold-after-spec", "do-not-merge"],
  holdLabel: "on-hold",
  lookLabels: ["ux-impact"],
  agentDecidedLabel: "agent-decided",
  needsDecisionLabel: "needs-decision",
  fogLabel: "needs-direction",
  priorityLabelPrefix: "priority:",
  wayfinderMapLabel: "wayfinder:map",
  wayfinderTicketPrefix: "wayfinder:",
  seenRetentionDays: 7,
  stuckAfterHours: 3,
  closedLookbackDays: 60,
  fullSyncHours: 6,
  coordinatorCommand: "/aw-coordinate",
};

/** An override as `~/.tandem/state.json` may hold it: today's fields, or the ones before #57 (old key names, an "Inbox" Phase). */
export type StoredWorkflow = Partial<Omit<WorkflowConfig, "phaseRules">> & {
  phaseRules?: { phase: string; when: PhaseCondition }[];
  handedStatus?: string;
  unhandedStatus?: string;
};

/**
 * The developer's override over the defaults. An override written before #57 still reads: `handedStatus`/`unhandedStatus` become
 * `stagedStatus`/`unstagedStatus`; its "Inbox" Phase rules go (their labels become `inboxLabels` unless it sets them: the Inbox is a group
 * in Backlog now), and it gets the default Todo rule before its first Backlog rule when it has no Todo rule (else Todo Cards read as Backlog).
 */
export function mergeWorkflow(override: StoredWorkflow | undefined): WorkflowConfig {
  const { handedStatus, unhandedStatus, phaseRules, ...rest } = override ?? {};
  const merged: WorkflowConfig = { ...DEFAULT_WORKFLOW, ...rest };
  if (rest.stagedStatus === undefined && typeof handedStatus === "string") merged.stagedStatus = handedStatus;
  if (rest.unstagedStatus === undefined && typeof unhandedStatus === "string") merged.unstagedStatus = unhandedStatus;
  // the default Todo rule reads the staged status: an override that renames it (old key or new) without rules of its own keeps a Todo column
  const todoOn = (status: string): PhaseRule => ({ phase: "Todo", when: { ...TODO_RULE.when, anyStatus: [status] } });
  if (!Array.isArray(phaseRules)) {
    if (merged.stagedStatus !== DEFAULT_WORKFLOW.stagedStatus) merged.phaseRules = merged.phaseRules.map((r) => (r === TODO_RULE ? todoOn(merged.stagedStatus) : r));
    return merged;
  }
  const legacyInbox = phaseRules.filter((r) => r.phase === "Inbox").flatMap((r) => r.when.anyLabel ?? []);
  if (rest.inboxLabels === undefined && legacyInbox.length) merged.inboxLabels = [...new Set(legacyInbox)];
  const rules = phaseRules.filter((r): r is PhaseRule => r.phase !== "Inbox");
  if (!rules.some((r) => r.phase === "Todo")) {
    const at = rules.findIndex((r) => r.phase === "Backlog");
    rules.splice(at < 0 ? rules.length : at, 0, todoOn(merged.stagedStatus));
  }
  merged.phaseRules = rules;
  return merged;
}
