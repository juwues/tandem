import { describe, expect, it } from "vitest";
import { buildCard, nextStepNote, onBoard, toLookAt, waitingId, waitingOnMe } from "./card.ts";
import { DEFAULT_WORKFLOW as cfg } from "./config.ts";
import { answerComment, challengeComment, digestThread, parseMarker, prVerdictComment, roundReactionComment } from "./contract.ts";
import { demoIssues, requestBody } from "./fixtures.ts";
import type { RawIssue } from "./types.ts";

const now = Date.parse("2026-11-04T12:00:00Z");
const cards = () => demoIssues(now).map((i) => buildCard(i, cfg, null));
const card = (n: number, repo = "acme/app") => cards().find((c) => c.repo === repo && c.number === n)!;

describe("markers", () => {
  it("parses decision and note kinds", () => {
    expect(parseMarker("<!-- decision-request D3 -->\nx")).toMatchObject({ kind: "request", id: "D3" });
    expect(parseMarker("<!-- decision-note round R2 -->")).toMatchObject({ kind: "note", note: "round", round: 2 });
    expect(parseMarker("<!-- decision-note look -->")).toMatchObject({ note: "look" });
    expect(parseMarker("<!-- decision-note -->\nsummary")).toMatchObject({ kind: "note", note: null });
    expect(parseMarker("plain user comment")).toBeNull();
  });

  it("reads question, options, recommendation and preview of a request", () => {
    const [r] = digestThread([{ id: "1", author: "u", createdAt: "2026-11-04T10:00:00Z", url: "u", body: requestBody("D1", "Pick one?\nPreview: http://x/y\n- A: first\n- B: second\nRecommendation: B (confidence high)") }]).requests;
    expect(r).toMatchObject({ id: "D1", question: "Pick one?", options: ["A: first", "B: second"], recommendation: "B (confidence high)", preview: "http://x/y", answer: null });
  });

  it("treats an unmarked comment after a request as the answer", () => {
    const t = digestThread([
      { id: "1", author: "u", createdAt: "a", url: "u", body: requestBody("D1", "Q?\n- A\n- B") },
      { id: "2", author: "u", createdAt: "b", url: "u", body: "B" },
    ]);
    expect(t.requests[0]!.answer).toBe("B");
  });
});

describe("phases", () => {
  it("maps labels and state to phases", () => {
    // untriaged Cards are Backlog, in its Inbox group (#57)
    expect(card(101)).toMatchObject({ phase: "Backlog", inbox: true });
    expect(card(102)).toMatchObject({ phase: "Backlog", inbox: true }); // fog: no lane
    expect(card(103)).toMatchObject({ phase: "Backlog", inbox: false });
    expect(card(103).nextStep).toBe("specify");
    expect(card(104).phase).toBe("UX Design");
    expect(card(106).phase).toBe("Build");
    expect(card(108).phase).toBe("Done");
  });
});

describe("phases from the native issue status (#18, #44): the status carries started work, no phase labels", () => {
  const raw = (n: number) => demoIssues(now).find((i) => i.repo === "acme/app" && i.number === n)!;
  const phase = (over: Partial<RawIssue>, base = 103) => buildCard({ ...raw(base), ...over }, cfg, null).phase;
  it("In progress is UX Design in the design lane, else Build; In review is Build, with no phase label at all", () => {
    expect(phase({ labels: ["needs-design"], status: "In progress" })).toBe("UX Design");
    expect(phase({ labels: ["needs-spec"], status: "In progress" })).toBe("Build");
    expect(phase({ labels: ["ready"], status: "In progress" })).toBe("Build");
    expect(phase({ labels: [], status: "In progress" })).toBe("Build");
    expect(phase({ labels: ["ready"], status: "In review" })).toBe("Build");
    expect(phase({ labels: ["needs-design"], status: "In review" })).toBe("Build");
    expect(card(112)).toMatchObject({ phase: "Build", status: "In progress", labels: ["ready"] }); // the demo Card without a phase label
  });
  const openPr = { number: 9, title: "pr", url: "u", state: "open" as const, isDraft: false, labels: [], body: "Closes #103", updatedAt: new Date(now).toISOString() };
  it("Backlog, no status or an unknown one read as Backlog; an open PR is Build (#57)", () => {
    for (const status of ["Backlog", null, undefined, "Something new"]) {
      expect(phase({ labels: ["needs-design"], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: ["needs-spec"], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: ["ready"], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: ["inbox"], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: [], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: ["ready"], status, pullRequests: [{ ...openPr }] }), String(status)).toBe("Build");
    }
    // an issue read before statuses existed (an older cache, a repo without them) has no `status` key at all: Backlog
    const { status: _, ...old } = raw(105);
    expect(buildCard(old, cfg, null)).toMatchObject({ phase: "Backlog", status: null });
  });
  it("Todo is the status Todo on an open Card that is not on hold and not needing direction (#57)", () => {
    expect(phase({ labels: ["ready"], status: "Todo" })).toBe("Todo");
    expect(phase({ labels: [], status: "Todo" })).toBe("Todo");
    expect(phase({ labels: ["inbox"], status: "Todo" })).toBe("Todo");
    expect(phase({ labels: ["ready", "on-hold"], status: "Todo" })).toBe("Backlog");
    expect(phase({ labels: ["needs-direction"], status: "Todo" })).toBe("Backlog");
    expect(phase({ labels: ["ready", "on-hold-after-spec"], status: "Todo" })).toBe("Todo"); // a merge hold stops no pickup
    expect(phase({ labels: ["ready"], status: "Todo", pullRequests: [{ ...openPr }] })).toBe("Build");
    expect(phase({ state: "closed", stateReason: "completed", status: "Todo", closedAt: new Date(now).toISOString() })).toBe("Done");
    expect(buildCard({ ...raw(103), labels: ["ready"], status: "Todo" }, cfg, null).inbox).toBe(false);
  });
  it("the Inbox group: a Backlog Card with an Inbox label or no Next step; read from the config (#57)", () => {
    const inbox = (labels: string[], c = cfg) => buildCard({ ...raw(103), labels, status: "Backlog" }, c, null).inbox;
    expect(inbox(["inbox"])).toBe(true);
    expect(inbox(["inbox", "ready"])).toBe(true);
    expect(inbox([])).toBe(true);
    expect(inbox(["needs-spec", "needs-direction"])).toBe(true); // fog: no Next step
    expect(inbox(["needs-spec"])).toBe(false);
    expect(inbox(["triage", "ready"], { ...cfg, inboxLabels: ["triage"] })).toBe(true);
    expect(inbox(["inbox", "ready"], { ...cfg, inboxLabels: ["triage"] })).toBe(false);
  });
  it("a sprint tracker (label sprint, no lane label, no status) is running Build work, never Inbox; its members stay where their status puts them (#57)", () => {
    const tracker = (c = cfg) => buildCard({ ...raw(103), labels: ["sprint"], status: null }, c, null);
    expect(tracker()).toMatchObject({ phase: "Build", inbox: false, nextStep: null });
    expect(phase({ labels: ["sprint"], status: "Backlog" })).toBe("Build");
    // members carry `sprint` and a lane label: Backlog, Todo and In progress read as for any Card
    expect(phase({ labels: ["sprint", "needs-spec"], status: "Backlog" })).toBe("Backlog");
    expect(phase({ labels: ["sprint", "ready"], status: null })).toBe("Backlog");
    expect(phase({ labels: ["sprint", "ready"], status: "Todo" })).toBe("Todo");
    expect(phase({ labels: ["sprint", "ready"], status: "In progress" })).toBe("Build");
    expect(phase({ labels: ["sprint", "needs-design"], status: "In progress" })).toBe("UX Design");
    expect(phase({ labels: ["sprint", "inbox"], status: null })).toBe("Backlog");
    // a closed tracker is Done; the rule is configuration: dropping it puts the tracker back in the Inbox
    expect(phase({ labels: ["sprint"], state: "closed", stateReason: "completed", closedAt: new Date(now).toISOString() })).toBe("Done");
    expect(tracker({ ...cfg, phaseRules: cfg.phaseRules.filter((r) => !r.when.anyLabel?.includes("sprint")) })).toMatchObject({ phase: "Backlog", inbox: true });
    expect(card(134)).toMatchObject({ labels: ["sprint"], status: null, phase: "Build", inbox: false });
  });
  it("a leftover phase label moves no Card (#44): only the status carries started work", () => {
    for (const status of ["Backlog", null]) {
      expect(phase({ labels: ["needs-design", "phase:design"], status }), String(status)).toBe("Backlog");
      expect(phase({ labels: ["ready", "phase:build"], status }), String(status)).toBe("Backlog");
    }
    expect(cfg.phaseRules.flatMap((r) => r.when.anyLabel ?? []).filter((l) => l.startsWith("phase:"))).toEqual([]);
  });
  it("every Phase without any phase label: UX Design, Build, Backlog, Done", () => {
    expect(phase({ labels: ["needs-design"], status: "In progress" })).toBe("UX Design");
    expect(phase({ labels: ["ready"], status: "In progress" })).toBe("Build");
    expect(phase({ labels: ["ready"], status: "In review" })).toBe("Build");
    expect(phase({ labels: ["needs-spec"], status: "Backlog" })).toBe("Backlog");
    expect(phase({ state: "closed", stateReason: "completed", status: "Done", closedAt: new Date(now).toISOString() })).toBe("Done");
    // the demo Cards that are in flight carry In progress and no phase label
    expect(demoIssues(now).flatMap((i) => i.labels).filter((l) => l.startsWith("phase:"))).toEqual([]);
    expect(card(104)).toMatchObject({ phase: "UX Design", status: "In progress" });
    expect(card(106)).toMatchObject({ phase: "Build", status: "In progress" });
  });
  it("is configuration: other status names, or rules without any status, work the same way", () => {
    const named = { ...cfg, phaseRules: cfg.phaseRules.map((r) => (r.when.anyStatus ? { ...r, when: { ...r.when, anyStatus: ["Doing"] } } : r)) };
    expect(buildCard({ ...raw(103), status: "Doing" }, named, null).phase).toBe("Build");
    expect(buildCard({ ...raw(103), status: "In progress" }, named, null).phase).toBe("Backlog");
    const labelsOnly = { ...cfg, phaseRules: cfg.phaseRules.filter((r) => !r.when.anyStatus) };
    expect(buildCard({ ...raw(103), status: "In progress" }, labelsOnly, null).phase).toBe("Backlog");
  });
  it("a Card carries its status; the demo data has a staged Card and a staged one on hold", () => {
    expect(card(132)).toMatchObject({ status: "Todo", phase: "Todo" });
    expect(card(133)).toMatchObject({ status: "Todo", phase: "Backlog", onHold: true });
    expect(card(130)).toMatchObject({ status: null, phase: "Backlog" });
  });
});

describe("priority and fog", () => {
  it("derives priority from priority:<n> (lowest wins), fog from the label", () => {
    expect(card(103).priority).toBe(2);
    expect(card(101).priority).toBeNull();
    const odd = { ...demoIssues(now).find((i) => i.number === 103)!, labels: ["needs-spec", "priority:3", "priority:1", "priority:9"] };
    expect(buildCard(odd, cfg, null).priority).toBe(1);
    expect(card(116)).toMatchObject({ fog: true, phase: "Backlog", inbox: true, nextStep: null });
    expect(card(101).fog).toBe(false);
  });
});

describe("the Next step a Board Card says", () => {
  it("in Backlog and Todo always, in UX Design and Build only when it is not the Phase's own step, never in Done", () => {
    expect(nextStepNote(card(103), cfg)).toBe("specify"); // Backlog
    expect(nextStepNote(card(130), cfg)).toBe("build"); // Backlog
    expect(nextStepNote(card(104), cfg)).toBeNull(); // UX Design, design
    expect(nextStepNote(card(107), cfg)).toBeNull(); // Build, build
    expect(nextStepNote(card(105), cfg)).toBe("specify"); // Build, still to specify
    expect(nextStepNote({ phase: "Done", nextStep: "build" }, cfg)).toBeNull();
    expect(nextStepNote({ phase: "Backlog", nextStep: null }, cfg)).toBeNull();
    expect(nextStepNote({ phase: "Todo", nextStep: "build" }, cfg)).toBe("build");
  });
  it("follows the configuration, not the Phase names", () => {
    expect(nextStepNote(card(107), { phaseStep: {} })).toBe("build");
    expect(nextStepNote(card(105), { phaseStep: { Build: "specify" } })).toBeNull();
  });
});

describe("waiting on me", () => {
  it("classifies what waits", () => {
    expect(card(104).waiting?.kind).toBe("design-round");
    expect(card(105).waiting?.kind).toBe("decision");
    expect(card(106).waiting?.kind).toBe("pr-approval");
    expect(card(103).waiting).toBeNull();
  });

  it("an agent decision never waits on me: no waiting, no notification id, the Card keeps its other state", () => {
    const c = card(107);
    expect(c.agentDecisions).toHaveLength(1);
    expect(c.decisionsToAccept).toEqual(["D1"]);
    expect(c.waiting).toBeNull();
    expect(c.awaitingPickup).toBe(false);
    expect(c.phase).toBe("Build");
    expect(waitingId(c)).toBeNull();
    expect(waitingOnMe(cards()).map((x) => x.number)).not.toContain(107);
  });

  it("a real blocker next to agent decisions waits for the blocker only", () => {
    const c = card(127);
    expect(c.waiting).toMatchObject({ kind: "decision", requestId: "D3" });
    expect(c.agentDecisions.map((d) => d.id)).toEqual(["D1", "D2", "D4"]);
    expect(c.decisionsToAccept).toEqual(["D2", "D4"]); // D1 has a reply (challenged)
    expect(waitingId(c)).toBe(`acme/app#127:decision:${c.waiting!.since}`);
  });

  it("decisions to accept need the agent-decided label and no reply", () => {
    const raw = demoIssues(now).find((i) => i.number === 107)!;
    expect(buildCard({ ...raw, labels: raw.labels.filter((l) => l !== "agent-decided") }, cfg, null).decisionsToAccept).toEqual([]);
    expect(buildCard({ ...raw, comments: [...raw.comments, { ...raw.comments[0]!, id: "x", body: "change D1" }] }, cfg, null).decisionsToAccept).toEqual([]);
  });

  it("a closed Card has no decisions to accept, even with the label still on", () => {
    const raw = demoIssues(now).find((i) => i.number === 107)!;
    const closed = buildCard({ ...raw, state: "closed", stateReason: "completed", closedAt: new Date(now).toISOString() }, cfg, null);
    expect(closed.agentDecisions).toHaveLength(1); // still listed in Decided, but nothing to accept or challenge
    expect(closed.decisionsToAccept).toEqual([]);
  });

  it("orders closest to Done first, then oldest", () => {
    expect(waitingOnMe(cards()).map((c) => c.number)).toEqual([106, 173, 177, 180, 170, 127, 171, 172, 184, 117, 105, 185, 118, 175, 178, 179, 110, 104, 182, 183]);
  });

  it("an answered request is awaiting pickup, not waiting", () => {
    const issue = demoIssues(now).find((i) => i.number === 105)!;
    issue.comments.push({ id: "x", author: "u", createdAt: "z", url: "u", body: answerComment("D1", "B") });
    const c = buildCard(issue, cfg, null);
    expect(c.waiting).toBeNull();
    expect(c.awaitingPickup).toBe(true);
  });
});

describe("a reply belongs to the decision it names (#26)", () => {
  const withReply = (n: number, body: string) => {
    const raw = demoIssues(now).find((i) => i.number === n)!;
    const reply = { id: "x", author: "u", createdAt: "z", url: "u", body };
    raw.comments.push(reply);
    return buildCard(raw, cfg, null);
  };

  it("an answer to D3 after a later record answers D3: awaiting pickup, no longer waiting, D2 still to accept", () => {
    const c = withReply(127, answerComment("D3", "B"));
    expect(c.waiting).toBeNull();
    expect(c.awaitingPickup).toBe(true);
    expect(c.requests.find((r) => r.id === "D3")!.answer).toBe("Decision D3: B");
    expect(c.agentDecisions.find((d) => d.id === "D2")!.challenge).toBeNull();
    expect(c.decisionsToAccept).toEqual(["D2", "D4"]);
  });

  it("a challenge to D2 while D3 is open keeps the Card waiting on D3 and takes D2 off the accept list", () => {
    const c = withReply(127, challengeComment("D2", "log at info"));
    expect(c.waiting).toMatchObject({ kind: "decision", requestId: "D3" });
    expect(c.awaitingPickup).toBe(false);
    expect(c.agentDecisions.find((d) => d.id === "D2")!.challenge).toBe("Decision D2: log at info");
    expect(c.decisionsToAccept).toEqual(["D4"]);
  });

  it("an unprefixed comment still lands on the nearest earlier marked comment (D4 here)", () => {
    const c = withReply(127, "B");
    expect(c.waiting).toMatchObject({ requestId: "D3" });
    expect(c.decisionsToAccept).toEqual(["D2"]);
  });
});

describe("done and look", () => {
  it("keeps an unseen Look card and drops it 7 days after Seen", () => {
    expect(toLookAt(cards()).map((c) => c.number)).toEqual([108, 119, 163, 162, 161, 160, 164, 165, 176]);
    const raw = demoIssues(now).find((i) => i.number === 108)!;
    const seen = buildCard(raw, cfg, "2026-11-01T12:00:00Z");
    expect(onBoard(seen, cfg, new Date(now))).toBe(true);
    expect(onBoard(seen, cfg, new Date(now + 5 * 86_400_000))).toBe(false);
  });

  it("counts a Done card without UX impact as Seen at close", () => {
    const c = card(23, "acme/agent-workflow");
    expect(c.needsLook).toBe(false);
    expect(c.seenAt).toBe(c.closedAt);
  });

  it("parses the Look note and round screenshots", () => {
    expect(card(108).look).toMatchObject({ preview: "http://localhost:5317/settings?seed=demo", path: "/settings?seed=demo" });
    expect(card(108).look!.checks).toHaveLength(2);
    const r = card(104).rounds[0]!;
    expect(r.variants.map((v) => v.key)).toEqual(["a", "b", "c"]);
    expect(r.screenshots.filter((s) => s.variant === "b" && s.viewport === "mobile")).toHaveLength(1);
  });
});

describe("what Tandem writes", () => {
  it("writes unmarked comments", () => {
    expect(roundReactionComment({ round: 1, picks: ["b"], rejects: ["c"], comment: "header from a" })).toBe("R1:\n- pick: b\n- reject: c\n\nheader from a");
    expect(prVerdictComment("D1", "approve", "")).toBe("Decision D1: Approve: merge");
    expect(parseMarker(answerComment("D1", "B"))).toBeNull();
  });
});

describe("waitingId", () => {
  it("identifies one waiting event and is null when nothing waits", () => {
    const w = card(105);
    expect(w.waiting).not.toBeNull();
    expect(waitingId(w)).toBe(`acme/app#105:${w.waiting!.kind}:${w.waiting!.since}`);
    expect(waitingId({ key: "r/x#1", waiting: null })).toBeNull();
  });
});

describe("demo data", () => {
  it("has one issue per repo and number (the fixture cache keeps the last of two)", () => {
    const keys = demoIssues(now).map((i) => `${i.repo}#${i.number}`);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });
});

describe("to look at with a Card still open", () => {
  it("keeps the named Card in the list once it is Seen, in its place", () => {
    const all = cards().map((c) => (c.number === 119 ? { ...c, seenAt: "2026-11-05T10:00:00Z" } : c));
    expect(toLookAt(all).map((c) => c.number)).not.toContain(119);
    expect(toLookAt(all, all.find((c) => c.number === 119)!.key).map((c) => c.number)).toEqual([108, 119, 163, 162, 161, 160, 164, 165, 176]);
  });
});

describe("what waits, by hand on GitHub or through Tandem (#14, #16)", () => {
  const at = (h: number) => new Date(now + h * 3_600_000).toISOString();
  let n = 0;
  const say = (body: string, h: number) => ({ id: `m${++n}`, author: "u", createdAt: at(h), url: "u", body });
  /** The thread shape of the case in #16 (kan-do #423): D1 asked, answered through the coordinator and resumed, a plain note, D2 asked, and a later note that D2 stays open. */
  const thread = () => [
    say(requestBody("D1", "Which of the four directions?\n- A: Sunlit Desk\n- B: Colour Lanes"), 0),
    say("<!-- decision-answer D1 -->\nAnswer from the user (via the coordinator): another round with new variants of A and C", 1),
    say("<!-- decision-resolved D1 -->\nResuming with: round 2", 1),
    say("<!-- decision-note -->\nDesign round 2 started (autonomous worker).", 2),
    say(requestBody("D2", "Which of the seven A/C variants?\n- A1: Butter Desk\n- H1: Sunlit Outline"), 3),
    say("<!-- decision-note -->\nD2 stays open: the user chose to skip it for now. Nothing else waits.", 4),
  ];
  const issue = (over: Partial<ReturnType<typeof demoIssues>[number]> = {}) => ({ ...demoIssues(now).find((i) => i.number === 105)!, labels: ["needs-design", "needs-decision"], status: "In progress", comments: thread(), ...over });
  const build = (over: Parameters<typeof issue>[0] = {}) => buildCard(issue(over), cfg, null);

  it("an open request waits while the issue is open and labelled, whatever notes follow it", () => {
    const c = build();
    expect(c.waiting).toMatchObject({ kind: "decision", requestId: "D2" });
    expect(c.awaitingPickup).toBe(false);
    expect(c.requests.map((r) => [r.id, r.resolved])).toEqual([["D1", true], ["D2", false]]);
  });

  it("an answer typed on GitHub counts: `D<k>:` anywhere after the request, a plain comment when the request is the nearest marked comment", () => {
    const direct = thread().slice(0, 5); // D2 is the last marked comment
    for (const [comments, body] of [[thread(), "D2: H1"], [direct, "D2: H1"], [direct, "H1, but with A3's pill headings"]] as const) {
      const c = build({ comments: [...comments, say(body, 5)] });
      expect(c.waiting, body).toBeNull();
      expect(c.awaitingPickup, body).toBe(true);
      expect(c.requests.find((r) => r.id === "D2")!.answer, body).toBe(body);
    }
  });

  it("a plain comment after a later note replies to that note, not to the request (the rule `decide.sh` reads by too): the request still waits", () => {
    const c = build({ comments: [...thread(), say("H1, but with A3's pill headings", 5)] });
    expect(c.waiting).toMatchObject({ requestId: "D2" });
  });

  it("a resolved marker, a removed needs-decision label or a closed issue ends the wait and the pickup", () => {
    const resolved = build({ comments: [...thread(), say("D2: H1", 5), say("<!-- decision-resolved D2 -->\nResuming with: H1", 6)] });
    const unlabelled = build({ labels: ["needs-design"] });
    const closed = build({ state: "closed", stateReason: "completed", closedAt: at(7) });
    for (const c of [resolved, unlabelled]) expect(c).toMatchObject({ waiting: null, awaitingPickup: false });
    expect(closed.waiting).toBeNull();
  });
});
