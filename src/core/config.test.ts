import { describe, expect, it } from "vitest";
import { buildCard } from "./card.ts";
import { DEFAULT_WORKFLOW, mergeWorkflow } from "./config.ts";
import type { RawIssue } from "./types.ts";

const issue = (labels: string[], status: string | null): RawIssue => ({
  repo: "o/r",
  number: 1,
  title: "t",
  body: "",
  url: "u",
  labels,
  state: "open",
  stateReason: null,
  status,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  closedAt: null,
  comments: [],
  pullRequests: [],
});

describe("mergeWorkflow (#57)", () => {
  it("no override is the default", () => {
    expect(mergeWorkflow(undefined)).toEqual(DEFAULT_WORKFLOW);
    expect(mergeWorkflow({})).toEqual(DEFAULT_WORKFLOW);
  });

  it("reads an override written before #57: old status keys, Inbox Phase rules, no Todo rule", () => {
    // literally what a `~/.tandem/state.json` "workflow" could hold before #57 (the then default rules, with a renamed Inbox label)
    const old = JSON.parse(`{
      "handedStatus": "Ready",
      "unhandedStatus": "Icebox",
      "phaseRules": [
        { "phase": "Done", "when": { "state": "closed" } },
        { "phase": "Inbox", "when": { "anyLabel": ["triage"] } },
        { "phase": "UX Design", "when": { "anyStatus": ["In progress"], "anyLabel": ["needs-design"] } },
        { "phase": "Build", "when": { "anyStatus": ["In progress", "In review"] } },
        { "phase": "Build", "when": { "openPr": true } },
        { "phase": "Backlog", "when": { "anyLabel": ["needs-design", "needs-spec", "ready"] } },
        { "phase": "Inbox", "when": {} }
      ]
    }`);
    const cfg = mergeWorkflow(old);
    expect(cfg.stagedStatus).toBe("Ready");
    expect(cfg.unstagedStatus).toBe("Icebox");
    expect(cfg.inboxLabels).toEqual(["triage"]);
    expect(cfg.phaseRules.map((r) => r.phase)).toEqual(["Done", "UX Design", "Build", "Build", "Todo", "Backlog"]);
    expect(cfg.phaseRules[4]!.when).toEqual({ state: "open", anyStatus: ["Ready"], noLabel: ["on-hold", "needs-direction"] });
    expect(cfg).not.toHaveProperty("handedStatus");
    // and the Cards read as they do with today's defaults
    expect(buildCard(issue(["ready"], "Ready"), cfg, null)).toMatchObject({ phase: "Todo" });
    expect(buildCard(issue(["triage"], null), cfg, null)).toMatchObject({ phase: "Backlog", inbox: true });
    expect(buildCard(issue([], null), cfg, null)).toMatchObject({ phase: "Backlog", inbox: true });
    expect(buildCard(issue(["needs-spec"], "Backlog"), cfg, null)).toMatchObject({ phase: "Backlog", inbox: false });
  });

  it("today's keys win over the old ones; an override with its own Todo rule keeps it", () => {
    const cfg = mergeWorkflow({ handedStatus: "Ready", stagedStatus: "Todo", inboxLabels: ["inbox"], phaseRules: [{ phase: "Todo", when: { anyStatus: ["Todo"] } }] });
    expect(cfg.stagedStatus).toBe("Todo");
    expect(cfg.phaseRules).toEqual([{ phase: "Todo", when: { anyStatus: ["Todo"] } }]);
  });

  it("an override without phase rules keeps the default rules", () => {
    expect(mergeWorkflow({ seenRetentionDays: 3 }).phaseRules).toEqual(DEFAULT_WORKFLOW.phaseRules);
  });

  it("an override with its own staged status and no phase rules gets the default Todo rule on that status (#58 review)", () => {
    for (const override of [{ handedStatus: "Ready" }, { stagedStatus: "Ready" }]) {
      const cfg = mergeWorkflow(override);
      expect(cfg.stagedStatus).toBe("Ready");
      expect(cfg.phaseRules.filter((r) => r.phase === "Todo").map((r) => r.when.anyStatus)).toEqual([["Ready"]]);
      expect(buildCard(issue(["ready"], "Ready"), cfg, null)).toMatchObject({ phase: "Todo" });
      expect(buildCard(issue(["ready"], "Todo"), cfg, null)).toMatchObject({ phase: "Backlog" });
      expect(buildCard(issue(["ready", "on-hold"], "Ready"), cfg, null)).toMatchObject({ phase: "Backlog" });
    }
    // the defaults themselves are left alone
    expect(DEFAULT_WORKFLOW.phaseRules.find((r) => r.phase === "Todo")!.when.anyStatus).toEqual(["Todo"]);
    expect(mergeWorkflow({ stagedStatus: "Todo" }).phaseRules).toEqual(DEFAULT_WORKFLOW.phaseRules);
  });
});
