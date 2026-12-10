import { describe, expect, it } from "vitest";
import { buildCard } from "./card.ts";
import { DEFAULT_WORKFLOW as cfg } from "./config.ts";
import { demoIssues } from "./fixtures.ts";
import { boardOrder } from "./card.ts";
import type { RawIssue } from "./types.ts";
import { handNotice, invertChange, moveNotice, moveRefusal, planMove, sendNotice, startNotice, planTriage, relabel, skipReason, startRequests, triageLabels } from "./triage.ts";

const now = Date.parse("2026-11-04T12:00:00Z");
const card = (n: number) => buildCard(demoIssues(now).find((i) => i.number === n && i.repo === "acme/app")!, cfg, null);

describe("next step", () => {
  it("sets the lane and drops inbox", () => {
    expect(triageLabels({ kind: "next", step: "specify" }, card(101), cfg)).toEqual({ add: ["needs-spec"], remove: ["inbox"] });
  });
  it("swaps the lane on a Backlog Card", () => {
    expect(triageLabels({ kind: "next", step: "build" }, card(103), cfg)).toEqual({ add: ["ready"], remove: ["needs-spec"] });
  });
  it("writes nothing when the lane is already set", () => {
    expect(triageLabels({ kind: "next", step: "specify" }, card(103), cfg)).toEqual({ add: [], remove: [] });
  });
  it("is label-only: the config decides the lane label", () => {
    const custom = { ...cfg, nextStep: { "step:spec": "specify" as const } };
    expect(triageLabels({ kind: "next", step: "specify" }, card(101), custom)).toEqual({ add: ["step:spec"], remove: ["inbox"] });
  });
});

describe("next step with a custom Inbox label", () => {
  const custom = { ...cfg, inboxLabels: ["triage"] };
  it("removes the Inbox label from the config, not a literal inbox", () => {
    const inInbox = { ...card(101), labels: ["triage"] };
    expect(triageLabels({ kind: "next", step: "specify" }, inInbox, custom)).toEqual({ add: ["needs-spec"], remove: ["triage"] });
    expect(planMove([inInbox], "Backlog", custom).steps[0]!.change).toEqual({ add: ["needs-spec"], remove: ["triage"] });
    expect(relabel(inInbox, planMove([inInbox], "Backlog", custom).steps[0]!.change, custom)).toMatchObject({ phase: "Backlog" });
  });
});

describe("hold", () => {
  it("toggles the on-hold label", () => {
    expect(triageLabels({ kind: "hold" }, card(103), cfg)).toEqual({ add: ["on-hold"], remove: [] });
    const held = { ...card(103), labels: ["needs-spec", "on-hold"] };
    expect(triageLabels({ kind: "hold" }, held, cfg)).toEqual({ add: [], remove: ["on-hold"] });
  });
  it("a set releases only when every Card is held", () => {
    const held = { ...card(103), labels: ["needs-spec", "on-hold"] };
    const mixed = planTriage({ kind: "hold" }, [held, card(101)], cfg);
    expect(mixed.steps.map((s) => [s.card.number, s.change])).toEqual([[101, { add: ["on-hold"], remove: [] }]]);
    expect(mixed.unchanged).toEqual([held]);
    const all = planTriage({ kind: "hold" }, [held], cfg);
    expect(all.steps[0]!.change).toEqual({ add: [], remove: ["on-hold"] });
  });
});

describe("applicability", () => {
  it("skips Done Cards and, for Next step, Cards past the Backlog", () => {
    expect(skipReason({ kind: "hold" }, card(108))).toBe("Done");
    expect(skipReason({ kind: "next", step: "build" }, card(106))).toBe("Build");
    expect(skipReason({ kind: "hold" }, card(106))).toBeNull();
  });
  it("hand needs a Next step and no waiting Feedback", () => {
    expect(skipReason({ kind: "hand" }, card(101))).toBe("no Next step");
    expect(skipReason({ kind: "hand" }, card(103))).toBeNull();
  });
  it("a bulk plan reports skipped Cards with the reason", () => {
    const p = planTriage({ kind: "next", step: "specify" }, [card(101), card(106), card(108)], cfg);
    expect(p.steps.map((s) => s.card.number)).toEqual([101]);
    expect(p.skipped.map((s) => [s.card.number, s.reason])).toEqual([[106, "Build"], [108, "Done"]]);
  });
});

describe("relabel (optimistic)", () => {
  it("re-derives Phase, Next step and hold from the new labels", () => {
    const c = card(101);
    const change = triageLabels({ kind: "next", step: "specify" }, c, cfg);
    expect(relabel(c, change, cfg)).toMatchObject({ phase: "Backlog", nextStep: "specify", onHold: false, labels: ["needs-spec"] });
    expect(relabel(c, { add: ["on-hold"], remove: [] }, cfg)).toMatchObject({ phase: "Backlog", inbox: true, onHold: true });
  });
  it("matches what buildCard derives from the same labels", () => {
    const c = card(101);
    const change = triageLabels({ kind: "next", step: "build" }, c, cfg);
    const raw = demoIssues(now).find((i) => i.number === 101 && i.repo === "acme/app")!;
    const rebuilt = buildCard({ ...raw, labels: relabel(c, change, cfg).labels! }, cfg, null);
    expect(relabel(c, change, cfg)).toMatchObject({ phase: rebuilt.phase, nextStep: rebuilt.nextStep, onHold: rebuilt.onHold });
  });
});

// Tandem no longer sets a priority (#17); a `priority:<n>` label set on GitHub is still read and orders the Board.
describe("priority (read only)", () => {
  it("relabel derives the chip from the labels", () => {
    expect(relabel(card(101), { add: ["priority:2"], remove: [] }, cfg).priority).toBe(2);
    expect(relabel(card(103), { add: [], remove: ["priority:2"] }, cfg).priority).toBeNull();
  });
  it("Board order: waiting, then priority ascending (none last), then last moved", () => {
    const base = card(103);
    const mk = (p: number | null, at: string, waiting = false) => ({ ...base, priority: p, updatedAt: at, waiting: waiting ? card(104).waiting : null });
    const sorted = [mk(null, "2026-11-04T10:00:00Z"), mk(2, "2026-11-01T00:00:00Z"), mk(1, "2026-10-01T00:00:00Z"), mk(3, "2026-11-04T09:00:00Z", true), mk(2, "2026-11-03T00:00:00Z")].sort(boardOrder);
    expect(sorted.map((c) => [c.priority, c.updatedAt.slice(0, 10), !!c.waiting])).toEqual([
      [3, "2026-11-04", true],
      [1, "2026-10-01", false],
      [2, "2026-11-03", false],
      [2, "2026-11-01", false],
      [null, "2026-11-04", false],
    ]);
  });
});

describe("fog (needs direction)", () => {
  const fog = () => card(116);
  it("derives from the label: stays in the Inbox group, no Next step", () => {
    expect(fog()).toMatchObject({ fog: true, phase: "Backlog", inbox: true, nextStep: null });
  });
  it("toggles the fog label on an Inbox Card; a set clears only when every Card has it", () => {
    expect(triageLabels({ kind: "fog" }, card(101), cfg)).toEqual({ add: ["needs-direction"], remove: [] });
    expect(triageLabels({ kind: "fog" }, fog(), cfg)).toEqual({ add: [], remove: ["needs-direction"] });
    expect(planTriage({ kind: "fog" }, [fog(), card(101)], cfg).steps.map((s) => [s.card.number, s.change.add])).toEqual([[101, ["needs-direction"]]]);
    expect(planTriage({ kind: "fog" }, [fog()], cfg).steps[0]!.change.remove).toEqual(["needs-direction"]);
  });
  it("marks only in the Inbox, but clears wherever the mark is (a fog Card that kept its lane label sits in Backlog)", () => {
    expect(skipReason({ kind: "fog" }, card(103))).toBe("Backlog");
    expect(skipReason({ kind: "fog" }, card(108))).toBe("Done");
    const backlogFog = buildCard({ ...demoIssues(now).find((i) => i.number === 103 && i.repo === "acme/app")!, labels: ["needs-spec", "needs-direction"] }, cfg, null);
    expect(backlogFog).toMatchObject({ phase: "Backlog", fog: true, inbox: true });
    expect(skipReason({ kind: "fog" }, backlogFog)).toBeNull();
    expect(planTriage({ kind: "fog" }, [backlogFog], cfg).steps.map((s) => s.change)).toEqual([{ add: [], remove: ["needs-direction"] }]);
    // with a Backlog Card that has no mark, nothing is marked there: that one is skipped, the marked one is cleared
    const plan = planTriage({ kind: "fog" }, [backlogFog, card(157)], cfg);
    expect(plan.skipped.map((s) => [s.card.number, s.reason])).toEqual([[157, "Backlog"]]);
    expect(plan.steps.map((s) => s.change.remove)).toEqual([["needs-direction"]]);
  });
  it("a Next step clears the marker and the inbox label", () => {
    expect(triageLabels({ kind: "next", step: "specify" }, fog(), cfg)).toEqual({ add: ["needs-spec"], remove: ["inbox", "needs-direction"] });
  });
  it("cannot be handed to an agent", () => {
    expect(skipReason({ kind: "hand" }, fog())).toBe("needs direction");
  });
  it("relabel shows the chip at once", () => {
    expect(relabel(card(101), { add: ["needs-direction"], remove: [] }, cfg)).toMatchObject({ fog: true, nextStep: null, phase: "Backlog", inbox: true });
  });
});

describe("hand to agent: notice and coordinator start", () => {
  const a = card(103);
  const b = { ...card(103), repo: "acme/other", number: 7, key: "acme/other#7" };
  const c = { ...card(103), number: 8, key: "acme/app#8" };
  it("says what was handed over and where no Run was found to send to", () => {
    expect(handNotice([a], [])).toBe("Handed to the coordinator · specify");
    expect(handNotice([a, b], [])).toBe("Handed to the coordinator · 2 Cards");
    expect(handNotice([], [a])).toBe("Not handed: no coordinator chat registered for app");
    expect(handNotice([a], [b])).toBe("Handed 1 Card to the coordinator; no coordinator chat registered for other");
    expect(handNotice([], [a, b])).toBe("No coordinator chat registered for app, other");
  });
  it("starts one coordinator per repo with every undelivered Card of that repo", () => {
    expect(startRequests([a, b, c])).toEqual([
      { repo: "acme/app", numbers: [103, 8] },
      { repo: "acme/other", numbers: [7] },
    ]);
  });
});

describe("handed to the coordinator", () => {
  const issue = (over: Partial<RawIssue> = {}) => ({ ...demoIssues(now).find((i) => i.number === 103 && i.repo === "acme/app")!, ...over });
  const handed = (over: Partial<RawIssue> = {}) => buildCard(issue({ status: "Todo", ...over }), cfg, null);
  it("is not offered for a Card on hold: no stage starts on it (agent-workflow docs/contract.md, `on-hold`)", () => {
    const held = (label: string) => buildCard(issue({ labels: ["needs-spec", label] }), cfg, null);
    expect(skipReason({ kind: "hand" }, buildCard(issue(), cfg, null))).toBeNull();
    expect(skipReason({ kind: "hand" }, held("on-hold"))).toBe("on hold");
    expect(planTriage({ kind: "hand" }, [held("on-hold"), card(105)], cfg).skipped.map((s) => [s.card.number, s.reason])).toContainEqual([103, "on hold"]);
    // the merge holds stop a merge, not a stage start
    expect(skipReason({ kind: "hand" }, held("on-hold-after-spec"))).toBeNull();
    expect(skipReason({ kind: "hand" }, held("do-not-merge"))).toBeNull();
    // the Board's own hold label decides, not a literal
    expect(skipReason({ kind: "hand" }, held("parked"), { holdLabel: "parked" })).toBe("on hold");
    expect(planTriage({ kind: "hand" }, [held("parked")], { ...cfg, holdLabel: "parked", holdLabels: ["parked"] }).skipped.map((s) => s.reason)).toEqual(["on hold"]);
    // released, it can be handed again; the hold itself stays a toggle on a held Card
    expect(skipReason({ kind: "hold" }, held("on-hold"))).toBeNull();
  });
  it("a staged Card is in Todo only while it is open, not on hold and not needing direction (#57)", () => {
    expect(handed().phase).toBe("Todo");
    expect(card(103).phase).toBe("Backlog");
    expect(handed({ labels: ["needs-spec", "on-hold"] }).phase).toBe("Backlog");
    expect(handed({ labels: ["needs-spec", "phase:build"] }).phase).toBe("Todo"); // a leftover phase label says nothing (#44)
    expect(handed({ status: "In progress" }).phase).toBe("Build"); // work started
    expect(handed({ state: "closed", stateReason: "completed" }).phase).toBe("Done");
  });
  it("merge holds (#41): a merge-held Card is not on hold, stays in Todo and says Merge held", () => {
    for (const l of ["on-hold-after-spec", "do-not-merge"]) {
      expect(handed({ labels: ["needs-spec", l] }), l).toMatchObject({ phase: "Todo", onHold: false, mergeHeld: true });
      expect(skipReason({ kind: "hand" }, handed({ labels: ["needs-spec", l] })), l).toBeNull();
      expect(buildCard(issue({ labels: ["needs-spec", l] }), cfg, null), l).toMatchObject({ phase: "Backlog", onHold: false, mergeHeld: true });
    }
    // on-hold wins; with a merge hold too, the Card is on hold and says only that
    expect(handed({ labels: ["needs-spec", "on-hold", "do-not-merge"] })).toMatchObject({ phase: "Backlog", onHold: true, mergeHeld: false });
    expect(card(103)).toMatchObject({ onHold: false, mergeHeld: false });
    const custom = { ...cfg, holdLabel: "parked", holdLabels: ["parked", "do-not-merge"] };
    expect(buildCard(issue({ labels: ["needs-spec", "parked"] }), custom, null)).toMatchObject({ onHold: true, mergeHeld: false });
    expect(buildCard(issue({ labels: ["needs-spec", "on-hold"] }), custom, null)).toMatchObject({ onHold: false, mergeHeld: false });
    expect(buildCard(issue({ labels: ["needs-spec", "do-not-merge"] }), custom, null)).toMatchObject({ onHold: false, mergeHeld: true });
  });
  it("relabel derives both holds like buildCard (#41); a hold takes a staged Card out of Todo until it is released", () => {
    const c = handed();
    expect(relabel(c, { add: ["do-not-merge"], remove: [] }, cfg)).toMatchObject({ onHold: false, mergeHeld: true, phase: "Todo" });
    expect(relabel(c, { add: ["on-hold-after-spec"], remove: [] }, cfg)).toMatchObject({ onHold: false, mergeHeld: true, phase: "Todo" });
    expect(relabel(c, { add: ["on-hold"], remove: [] }, cfg)).toMatchObject({ onHold: true, mergeHeld: false, phase: "Backlog", status: "Todo" });
    const both = { ...c, ...relabel(c, { add: ["on-hold", "do-not-merge"], remove: [] }, cfg) };
    expect(relabel(both, { add: [], remove: ["on-hold"] }, cfg)).toMatchObject({ onHold: false, mergeHeld: true, phase: "Todo" });
  });
  it("Hand to agent on a Todo Card sends it again (Start for one Card, D3); a hold still stops it", () => {
    const c = handed();
    expect(skipReason({ kind: "hand" }, c)).toBeNull();
    expect(skipReason({ kind: "hold" }, c)).toBeNull();
    expect(skipReason({ kind: "hand" }, handed({ labels: ["needs-spec", "on-hold"] }))).toBe("on hold");
  });
  it("a Next step or a hold is no move: a staged Card keeps its status; moves to Backlog or Inbox take it back (#57)", () => {
    const c = handed();
    expect(planTriage({ kind: "hold" }, [c], cfg).steps[0]!.change).toEqual({ add: ["on-hold"], remove: [] });
    expect(planTriage({ kind: "next", step: "build" }, [c], cfg).steps[0]!.change).toEqual({ add: ["ready"], remove: ["needs-spec"] });
    expect(planMove([c], "Inbox", cfg).steps[0]!.change).toEqual({ add: ["inbox"], remove: ["needs-spec"], status: "Backlog" });
    expect(planMove([c], "Backlog", cfg, "design").steps[0]!.change).toEqual({ add: ["needs-design"], remove: ["needs-spec"], status: "Backlog" });
    expect(planMove([c], "Backlog", cfg).steps[0]!.change).toEqual({ add: [], remove: [], status: "Backlog" });
    expect(planMove([card(103)], "Inbox", cfg).steps[0]!.change).toEqual({ add: ["inbox"], remove: ["needs-spec"] });
    expect(planMove([c], "Backlog", { ...cfg, unstagedStatus: "Parked" }).steps[0]!.change.status).toBe("Parked");
    // a staged Card on hold reads as Backlog; moving it to Backlog unstages it for good
    const held = handed({ labels: ["needs-spec", "on-hold"] });
    expect(planMove([held], "Backlog", cfg).steps[0]!.change).toEqual({ add: [], remove: [], status: "Backlog" });
  });
  it("Undo of a move puts the labels and the status back", () => {
    expect(invertChange({ add: ["inbox"], remove: ["needs-spec"], status: "Backlog" }, { status: "Todo" }, cfg)).toEqual({ add: ["needs-spec"], remove: ["inbox"], status: "Todo" });
    expect(invertChange({ add: [], remove: [], status: "Todo" }, { status: null }, cfg)).toEqual({ add: [], remove: [], status: "Backlog" });
    expect(invertChange({ add: ["inbox"], remove: [] })).toEqual({ add: [], remove: ["inbox"] });
  });
  it("names handed, undelivered and failed Cards in one notice", () => {
    const a = card(103);
    const b = { ...card(103), repo: "acme/other", number: 7, key: "acme/other#7" };
    expect(handNotice([], [], ["boom"])).toBe("Failed: boom");
    expect(handNotice([], [], ["boom", "x"])).toBe("2 failed: boom");
    expect(handNotice([a], [], ["boom"])).toBe("Handed to the coordinator · specify; 1 failed: boom");
    expect(handNotice([a], [b], ["boom"])).toBe("Handed 1 Card to the coordinator; no coordinator chat registered for other; 1 failed: boom");
    expect(handNotice([], [b], ["boom"])).toBe("No coordinator chat registered for other; 1 failed: boom");
  });
  it("names an unreachable Orca instead of saying no Run was found, and does not count it for Start coordinator (#63)", () => {
    const a = card(103);
    const b = { ...card(103), repo: "acme/other", number: 7, key: "acme/other#7" };
    const c = { ...card(103), number: 8, key: "acme/app#8" };
    const why = "could not reach Orca: orca terminal list timed out";
    expect(handNotice([], [], [], [{ card: a, reason: why }])).toBe(`Not handed over (${why})`);
    expect(handNotice([], [], [], [{ card: a, reason: why }, { card: b, reason: why }])).toBe(`2 Cards not handed over (${why})`);
    expect(handNotice([a], [], [], [{ card: b, reason: why }])).toBe(`Handed 1 Card to the coordinator; 1 Card not handed over (${why})`);
    expect(handNotice([], [a], [], [{ card: b, reason: why }])).toBe(`No coordinator chat registered for app; 1 Card not handed over (${why})`);
    expect(handNotice([a], [b], [], [{ card: c, reason: why }])).toBe(`Handed 1 Card to the coordinator; no coordinator chat registered for other; 1 Card not handed over (${why})`);
    expect(handNotice([], [], ["boom"], [{ card: a, reason: why }])).toBe(`Not handed over (${why}); 1 failed: boom`);
    expect(handNotice([], [a], [], [])).toBe("Not handed: no coordinator chat registered for app");
  });
  it("reports which repos started and which did not", () => {
    expect(startNotice(["a", "b"], [])).toBe("Coordinator starting for a, b");
    expect(startNotice(["a"], [{ repo: "b", error: "No local checkout known for b." }])).toBe("Coordinator starting for a; Could not start coordinator for b: No local checkout known for b.");
    expect(startNotice([], [{ repo: "b", error: "x" }])).toBe("Could not start coordinator for b: x");
  });
});

describe("planMove", () => {
  const steps = (plan: ReturnType<typeof planMove>) => plan.steps.map((s) => [s.card.number, s.change]);
  it("moves Inbox Cards to Backlog with their own Next step, else specify", () => {
    const withStep = { ...card(101), labels: ["inbox", "needs-design"], nextStep: "design" as const };
    const plan = planMove([card(101), withStep], "Backlog", cfg);
    expect(plan.steps.map((s) => s.change)).toEqual([
      { add: ["needs-spec"], remove: ["inbox"] },
      { add: [], remove: ["inbox"] },
    ]);
  });
  it("the picked Next step overrides every Card", () => {
    expect(steps(planMove([card(101), card(103)], "Backlog", cfg, "build"))).toEqual([
      [101, { add: ["ready"], remove: ["inbox"] }],
      [103, { add: ["ready"], remove: ["needs-spec"] }],
    ]);
  });
  it("a Backlog Card that already has the Next step is already there", () => {
    const plan = planMove([card(103)], "Backlog", cfg);
    expect(plan.steps).toEqual([]);
    expect(plan.same.map((c) => c.number)).toEqual([103]);
  });
  it("skips fog Cards and Cards in agent-owned Phases, with the reason", () => {
    const plan = planMove([card(116), card(106), card(101)], "Backlog", cfg);
    expect(plan.skipped.map((s) => [s.card.number, s.reason])).toEqual([[116, "needs direction"], [106, "Build"]]);
    expect(plan.steps.map((s) => s.card.number)).toEqual([101]);
  });
  it("skips closed and Done Cards", () => {
    const done = { ...card(101), phase: "Done" as const, state: "closed" as const };
    expect(planMove([done], "Inbox", cfg).skipped).toEqual([{ card: done, reason: "Done" }]);
  });
  it("moves Backlog Cards to Inbox: Inbox label added, lane labels removed, hold and priority kept", () => {
    const held = { ...card(103), labels: ["needs-spec", "on-hold", "priority:2"] };
    expect(planMove([held], "Inbox", cfg).steps[0]!.change).toEqual({ add: ["inbox"], remove: ["needs-spec"] });
    const relabelled = relabel(held, planMove([held], "Inbox", cfg).steps[0]!.change, cfg);
    expect(relabelled).toMatchObject({ phase: "Backlog", inbox: true, nextStep: null, onHold: true, priority: 2 });
  });
  it("Inbox Cards are already in Inbox", () => {
    expect(planMove([card(101)], "Inbox", cfg).same.map((c) => c.number)).toEqual([101]);
  });
  it("reads the Inbox label from the config, never a literal", () => {
    expect(planMove([card(103)], "Inbox", { ...cfg, inboxLabels: ["triage"] }).steps[0]!.change).toEqual({ add: ["triage"], remove: ["needs-spec"] });
    expect(planMove([card(103)], "Inbox", { ...cfg, inboxLabels: [] }).skipped).toEqual([{ card: card(103), reason: "no Inbox label in the workflow" }]);
  });
  it("stages Backlog Cards in Todo: the status Todo, a Card from the Inbox group triaged on the way (#57)", () => {
    expect(steps(planMove([card(103)], "Todo", cfg))).toEqual([[103, { add: [], remove: [], status: "Todo" }]]);
    expect(steps(planMove([card(101)], "Todo", cfg))).toEqual([[101, { add: ["needs-spec"], remove: ["inbox"], status: "Todo" }]]);
    expect(steps(planMove([card(101)], "Todo", cfg, "build"))).toEqual([[101, { add: ["ready"], remove: ["inbox"], status: "Todo" }]]);
    const staged = buildCard({ ...demoIssues(now).find((i) => i.number === 103 && i.repo === "acme/app")!, status: "Todo" }, cfg, null);
    expect(planMove([staged], "Todo", cfg).same).toEqual([staged]);
    expect(relabel(card(101), planMove([card(101)], "Todo", cfg).steps[0]!.change, cfg)).toMatchObject({ phase: "Todo", inbox: false, nextStep: "specify", status: "Todo" });
  });
  it("refuses to stage a Card on hold or needing direction, and Cards agents own, with the reason (#57)", () => {
    const held = { ...card(103), labels: ["needs-spec", "on-hold"] };
    const plan = planMove([held, card(116), card(106), card(108)], "Todo", cfg);
    expect(plan.skipped.map((s) => [s.card.number, s.reason])).toEqual([[103, "on hold: release it first"], [116, "needs direction: set the direction first"], [106, "Build"], [108, "Done"]]);
    expect(moveRefusal(planMove([held], "Todo", cfg), "Todo")).toBe("On hold: release it first");
    expect(moveRefusal(planMove([card(116)], "Todo", cfg), "Todo")).toBe("Needs direction: set the direction first");
    expect(moveRefusal(planMove([card(106), card(108)], "Todo", cfg), "Todo")).toBe("Not applicable: Build, Done");
    expect(moveRefusal(planMove([card(103)], "Backlog", cfg), "Backlog")).toBe("Already in Backlog");
  });
  it("a Next step the config has no lane label for moves nothing", () => {
    const custom = { ...cfg, nextStep: { "step:spec": "specify" as const } };
    expect(planMove([card(101)], "Backlog", custom, "build").skipped.map((s) => s.reason)).toEqual(["no lane label for build"]);
  });
  it("inverts a change for Undo", () => {
    expect(invertChange({ add: ["a"], remove: ["b", "c"] })).toEqual({ add: ["b", "c"], remove: ["a"] });
  });
});

describe("moveNotice", () => {
  it("names the count, the Phase and the resulting Next steps", () => {
    const plan = planMove([card(101), card(103)], "Backlog", cfg, "build");
    expect(moveNotice(plan, "Backlog", cfg, [])).toBe("Moved 2 Cards to Backlog (Build)");
    const mixed = planMove([card(101), { ...card(103), labels: ["inbox", "ready"], nextStep: "build" as const, inbox: true }], "Backlog", cfg);
    expect(moveNotice(mixed, "Backlog", cfg, [])).toBe("Moved 2 Cards to Backlog (Specify, Build)");
  });
  it("staging and unstaging say so (#57)", () => {
    expect(moveNotice(planMove([card(103)], "Todo", cfg), "Todo", cfg, [])).toBe("Staged app#103 in Todo");
    expect(moveNotice(planMove([card(101), card(103)], "Todo", cfg), "Todo", cfg, [])).toBe("Staged 2 Cards in Todo");
    const staged = buildCard({ ...demoIssues(now).find((i) => i.number === 103 && i.repo === "acme/app")!, status: "Todo" }, cfg, null);
    expect(moveNotice(planMove([staged], "Backlog", cfg), "Backlog", cfg, [])).toBe("Moved app#103 back to Backlog");
  });
  it("one Card is named by repo and number", () => {
    expect(moveNotice(planMove([card(101)], "Backlog", cfg), "Backlog", cfg, [])).toBe("Moved app#101 to Backlog (Specify)");
    expect(moveNotice(planMove([card(103)], "Inbox", cfg), "Inbox", cfg, [])).toBe("Moved app#103 to Inbox");
  });
  it("counts skipped, already-there and failed Cards", () => {
    const plan = planMove([card(101), card(106), card(103)], "Backlog", cfg);
    expect(moveNotice(plan, "Backlog", cfg, [])).toBe("Moved app#101 to Backlog (Specify), 1 skipped (Build), 1 already in Backlog");
    expect(moveNotice(plan, "Backlog", cfg, ["boom"])).toBe("Nothing moved, 1 skipped (Build), 1 already in Backlog, 1 failed: boom");
    expect(moveNotice(planMove([card(103)], "Backlog", cfg), "Backlog", cfg, [])).toBe("Already in Backlog");
  });
});

describe("sendNotice (Start N, #57)", () => {
  const a = card(103);
  const b = { ...card(103), repo: "acme/other", number: 7, key: "acme/other#7" };
  const c = { ...card(103), number: 8, key: "acme/app#8" };
  it("names the Cards sent, and what did not reach a coordinator", () => {
    expect(sendNotice([a, c], [])).toBe("Sent 2 Cards to the coordinator (#103 #8)");
    expect(sendNotice([a], [])).toBe("Sent 1 Card to the coordinator (#103)");
    expect(sendNotice([a], [b])).toBe("Sent 1 Card to the coordinator (#103); 1 Card not sent: no coordinator chat registered for other");
    expect(sendNotice([], [a, b])).toBe("2 Cards not sent: no coordinator chat registered for app, other");
    expect(sendNotice([], [], ["app#103: boom"], [{ card: a, reason: "Orca down" }])).toBe("1 Card not sent (Orca down); 1 failed: app#103: boom");
    expect(sendNotice([], [])).toBe("Nothing to send");
  });
});
