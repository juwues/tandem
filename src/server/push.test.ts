import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_RUN } from "../core/types.ts";
import { DEFAULT_WORKFLOW, mergeWorkflow } from "../core/config.ts";
import { coordinatorPrompt, OrcaPusher, pushBody, pushSubject, RUN_LIMIT, type Exec } from "./push.ts";

/** A stubbed `orca` + `git`: the Orca CLI is never called for real. */
function orcaStub() {
  const calls: string[][] = [];
  const s = {
    calls,
    /** terminal handle -> its worktree; `connected` false = the terminal is gone */
    terminals: [{ handle: "term_kan", connected: true, worktreePath: "/w/app" }] as { handle: string; connected: boolean; worktreePath: string }[],
    /** newest first; `handle` null = a coordinator in an Orca chat; `workers`: the worktree ids of its workers (`<repoId>::<path>`) */
    runs: [{ id: "run_a", handle: "term_kan" }] as { id: string; handle: string | null; workers?: string[] }[],
    /** the open agents (`orca agent list`) */
    agents: [] as { kind: string; worktreeId: string }[],
    /** Orca's repos and their main checkouts (`orca repo list`) */
    repos: [
      { id: "rid-app", path: "/w/app" },
      { id: "rid-tandem", path: "/w/tandem" },
    ],
    failing: new Set<string>(),
    remotes: { "/w/app": "git@github.com:acme/app.git", "/w/tandem": "https://github.com/acme/tandem" } as Record<string, string>,
    sends: () => calls.filter((c) => c[1] === "orchestration" && c[2] === "send"),
    count: (key: string) => calls.filter((c) => c.slice(1, 3).join(" ") === key).length,
    run: (async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "git") return { stdout: s.remotes[args[1]!] ?? "" };
      const key = args.slice(0, 2).join(" ");
      const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      if (s.failing.has(key) || (key === "orchestration worker-list" && s.failing.has(`worker-list ${flag("--run")}`))) throw new Error(`orca ${key} timed out`);
      const ok = (result: unknown) => ({ stdout: JSON.stringify({ ok: true, result }) });
      if (key === "terminal list") return ok({ terminals: s.terminals });
      // like Orca: 10 Runs unless --limit says otherwise; --full carries coordinator_handle
      if (key === "orchestration run-list") return ok({ runs: s.runs.slice(0, Number(flag("--limit") ?? 10)).map((r) => (args.includes("--full") ? { id: r.id, coordinator_handle: r.handle } : { id: r.id })) });
      if (key === "orchestration worker-list") return ok({ workers: (s.runs.find((r) => r.id === flag("--run"))?.workers ?? []).map((w) => ({ resource: { worktreeId: w } })) });
      if (key === "agent list") return ok({ agents: s.agents });
      if (key === "repo list") return ok({ repos: s.repos });
      if (key === "orchestration send") return ok({ id: "msg" });
      return ok({});
    }) as Exec,
  };
  return s;
}

/** A coordinator in an Orca chat in the app's main checkout (#64), its Run with workers in app worktrees. */
function chatStub() {
  const o = orcaStub();
  o.terminals = [];
  o.agents = [
    { kind: "chat", worktreeId: "rid-app::/w/app" },
    { kind: "chat", worktreeId: "rid-app::/w/wt/app-7" },
  ];
  o.runs = [{ id: "run_chat", handle: null, workers: ["rid-app::/w/wt/app-7", "rid-app::/w/wt/app-8"] }];
  return o;
}

const repo = "acme/app";
const send = (p: OrcaPusher) => p.push(repo, 7, "feedback", "D1 answered");

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-11-05T12:00:00Z") }));
afterEach(() => vi.useRealTimers());

describe("finding the Run to send to (only for a Push: the Board never shows it, #14)", () => {
  it("finds the live Run of a repo: the Push goes to it", async () => {
    const o = orcaStub();
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toEqual({ delivered: true, runId: "run_a", reason: null });
    expect(o.sends()).toEqual([["orca", "orchestration", "send", "--to", "run:run_a", "--type", "status", "--subject", pushSubject(repo, 7, "feedback"), "--body", pushBody(repo, 7, "feedback", "D1 answered"), "--json"]]);
  });

  it("says no Run was found only when Orca answered and none is live for the repo", async () => {
    const o = orcaStub();
    o.runs = [{ id: "run_a", handle: "term_gone" }]; // its terminal closed
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.sends()).toEqual([]);
  });

  it("asks Orca again before saying none: a coordinator started since the last look is found", async () => {
    const o = orcaStub();
    o.runs = [];
    const p = new OrcaPusher(o.run);
    await p.knownPaths(); // a first look: none
    o.runs = [{ id: "run_b", handle: "term_kan" }]; // started a moment ago, inside the cache window
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_b" });
  });

  it("reads every Run's coordinator from one run-list: a later look costs terminal list + run-list, nothing per Run", async () => {
    const o = orcaStub();
    o.runs = [
      { id: "run_a", handle: "term_kan" },
      { id: "run_old", handle: "term_gone" },
    ];
    const p = new OrcaPusher(o.run);
    await p.knownPaths();
    vi.advanceTimersByTime(20_000);
    await p.knownPaths();
    expect(o.count("orchestration run-list")).toBe(2);
    expect(o.count("orchestration run-show")).toBe(0);
    // every Run has a handle: chats and workers are never asked about
    expect(o.count("agent list") + o.count("repo list") + o.count("orchestration worker-list")).toBe(0);
  });

  it("a Run that cannot be read keeps its last answer while its chat is open: the Push does not flip to none", async () => {
    const o = chatStub();
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
    // the Run is known now; a newer Run the lookup cannot read yet comes up
    o.runs = [{ id: "run_new", handle: null, workers: ["rid-app::/w/wt/app-9"] }, ...o.runs];
    o.failing.add("worker-list run_new");
    vi.advanceTimersByTime(20_000);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
    // and the unreadable Run is asked again soon, not after the 15 s cache
    o.failing.clear();
    vi.advanceTimersByTime(2_500);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_new" });
  });

  it("an unreadable Run whose chat has closed is not kept: with no chat open in a main checkout, no Run without a handle can be live", async () => {
    const o = chatStub();
    const p = new OrcaPusher(o.run);
    await send(p);
    o.runs = [{ id: "run_new", handle: null, workers: ["rid-app::/w/wt/app-9"] }, ...o.runs];
    o.failing.add("worker-list run_new");
    o.agents = [{ kind: "chat", worktreeId: "rid-app::/w/wt/app-7" }]; // the coordinator's chat in the main checkout closed
    vi.advanceTimersByTime(20_000);
    expect(await send(p)).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.calls.filter((c) => c[2] === "worker-list" && c.includes("run_new"))).toHaveLength(0); // not even asked about
  });

  it("an Orca that cannot be asked keeps the last answer for a while, then says it cannot reach Orca", async () => {
    const o = orcaStub();
    const p = new OrcaPusher(o.run);
    await p.knownPaths();
    o.failing.add("terminal list");
    vi.advanceTimersByTime(20_000);
    expect(await send(p)).toMatchObject({ delivered: true });
    vi.advanceTimersByTime(130_000);
    expect((await send(p)).reason).toMatch(/^could not reach Orca: /);
    expect(await p.knownPaths()).toEqual({});
  });

  it("a Push that cannot reach Orca says so instead of claiming no Run was found", async () => {
    const o = orcaStub();
    o.failing.add("terminal list");
    const p = new OrcaPusher(o.run);
    const res = await send(p);
    expect(res).toMatchObject({ delivered: false, runId: null });
    expect(res.reason).toMatch(/^could not reach Orca: /);
    expect(res.reason).not.toBe(NO_RUN);
  });

  it("a Push never says none from an answer that is not complete: unreachable Orca with the repo missing from the stale answer", async () => {
    const o = orcaStub();
    o.runs = [];
    const p = new OrcaPusher(o.run);
    await p.knownPaths(); // a complete answer: none
    o.failing.add("terminal list"); // Orca goes away; the stale answer stands but is not an answer about now
    vi.advanceTimersByTime(20_000);
    const res = await send(p);
    expect(res).toMatchObject({ delivered: false, runId: null });
    expect(res.reason).toMatch(/^could not reach Orca: /);
    expect(res.reason).not.toBe(NO_RUN);
  });

  it("a Push never says none when a Run could not be read: a coordinator that is not readable yet is not none", async () => {
    const o = chatStub();
    o.failing.add("worker-list run_chat"); // just started; its worker-list times out under load
    const p = new OrcaPusher(o.run);
    const res = await send(p);
    expect(res).toMatchObject({ delivered: false, runId: null });
    expect(res.reason).toBe("could not read Orca Run run_chat: orca orchestration worker-list timed out");
    expect(o.sends()).toEqual([]);
    // once the Run can be read the same Push goes through
    o.failing.clear();
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
  });

  it("concurrent lookups share one", async () => {
    const o = orcaStub();
    const p = new OrcaPusher(o.run);
    await Promise.all([p.knownPaths(), p.knownPaths(), send(p)]);
    expect(o.calls.filter((c) => c[1] === "terminal")).toHaveLength(1);
  });

  it("knows the main checkout of each repo", async () => {
    const o = orcaStub();
    o.terminals.push({ handle: "term_w", connected: true, worktreePath: "/w/app/wt" }, { handle: "term_t", connected: true, worktreePath: "/w/tandem" });
    o.remotes["/w/app/wt"] = o.remotes["/w/app"]!;
    expect(await new OrcaPusher(o.run).knownPaths()).toEqual({ [repo]: "/w/app", "acme/tandem": "/w/tandem" });
  });
});

describe("a coordinator in an Orca chat (#64): its Run has no coordinator_handle", () => {
  it("finds the chat's Run by its workers' repo: the Push goes to it, subject and body unchanged", async () => {
    const o = chatStub();
    expect(await send(new OrcaPusher(o.run))).toEqual({ delivered: true, runId: "run_chat", reason: null });
    expect(o.sends()).toEqual([["orca", "orchestration", "send", "--to", "run:run_chat", "--type", "status", "--subject", pushSubject(repo, 7, "feedback"), "--body", pushBody(repo, 7, "feedback", "D1 answered"), "--json"]]);
  });

  it("several Runs of the repo, older ones finished: the newest wins", async () => {
    const o = chatStub();
    o.runs = [
      { id: "run_tandem", handle: null, workers: ["rid-tandem::/w/wt/t-1"] },
      { id: "run_new", handle: null, workers: ["rid-app::/w/wt/app-9"] },
      { id: "run_old", handle: null, workers: ["rid-app::/w/wt/app-1"] },
      { id: "run_older", handle: null, workers: ["rid-app::/w/wt/app-0"] },
    ];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: true, runId: "run_new" });
    // the older Runs of the repo are not asked about once it has its Run
    expect(o.calls.filter((c) => c[2] === "worker-list").map((c) => c[c.indexOf("--run") + 1])).toEqual(["run_tandem", "run_new"]);
  });

  it("finds a Run past the first 10 of run-list", async () => {
    const o = chatStub();
    o.runs = [...Array.from({ length: 12 }, (_, i) => ({ id: `run_x${i}`, handle: null, workers: ["rid-tandem::/w/wt/t"] })), ...o.runs];
    o.agents.push({ kind: "chat", worktreeId: "rid-tandem::/w/tandem" });
    o.runs[0]!.workers = ["rid-tandem::/w/wt/t"];
    // tandem's chat is answered by run_x0; app's Run is the 13th
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: true, runId: "run_chat" });
    const list = o.calls.find((c) => c[2] === "run-list")!;
    expect(list.slice(list.indexOf("--limit"), list.indexOf("--limit") + 2)).toEqual(["--limit", String(RUN_LIMIT)]);
  });

  it("no chat open in the repo's main checkout (only worker chats in worktrees): no Run found", async () => {
    const o = chatStub();
    o.agents = [{ kind: "chat", worktreeId: "rid-app::/w/wt/app-7" }];
    expect(await send(new OrcaPusher(o.run))).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.sends()).toEqual([]);
  });

  it("a terminal agent open in the main checkout is not a chat coordinator", async () => {
    const o = chatStub();
    o.agents = [{ kind: "terminal", worktreeId: "rid-app::/w/app" }];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: false, reason: NO_RUN });
  });

  it("no chat open anywhere: Runs without a handle are not asked about", async () => {
    const o = chatStub();
    o.agents = [];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: false, reason: NO_RUN });
    expect(o.count("orchestration worker-list")).toBe(0);
  });

  it("a Run with no workers yet is taken for no repo, and is asked again on the next look", async () => {
    const o = chatStub();
    o.runs = [{ id: "run_empty", handle: null, workers: [] }];
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toMatchObject({ delivered: false, reason: NO_RUN });
    o.runs[0]!.workers = ["rid-app::/w/wt/app-7"]; // its first worker started
    vi.advanceTimersByTime(20_000);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_empty" });
  });

  it("a Run's repo is the one most of its workers are in", async () => {
    const o = chatStub();
    o.agents.push({ kind: "chat", worktreeId: "rid-tandem::/w/tandem" });
    o.runs = [{ id: "run_mixed", handle: null, workers: ["rid-tandem::/w/wt/t-1", "rid-app::/w/wt/a-1", "rid-app::/w/wt/a-2", "folder:abc"] }];
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_mixed" });
    expect(await p.push("acme/tandem", 3, "feedback", "D1 answered")).toMatchObject({ delivered: false, reason: NO_RUN });
  });

  it("asks a Run's workers once: a later look costs no worker-list for a known Run", async () => {
    const o = chatStub();
    const p = new OrcaPusher(o.run);
    await send(p);
    vi.advanceTimersByTime(20_000);
    await send(p);
    expect(o.count("orchestration worker-list")).toBe(1);
    expect(o.count("orchestration run-list")).toBe(2);
  });

  it("a terminal Run and a chat Run of two repos in one look: each repo gets its own", async () => {
    const o = chatStub();
    o.terminals = [{ handle: "term_t", connected: true, worktreePath: "/w/tandem" }];
    o.runs = [{ id: "run_term", handle: "term_t" }, ...o.runs];
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
    expect(await p.push("acme/tandem", 3, "feedback", "D1 answered")).toMatchObject({ delivered: true, runId: "run_term" });
  });

  it("a terminal Run newer than the chat Run of the same repo wins; a chat Run newer than a terminal Run wins", async () => {
    const o = chatStub();
    o.terminals = [{ handle: "term_kan", connected: true, worktreePath: "/w/app" }];
    o.runs = [{ id: "run_term", handle: "term_kan" }, ...o.runs];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ runId: "run_term" });
    o.runs = [o.runs[1]!, o.runs[0]!];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ runId: "run_chat" });
  });

  it("a handle that is no connected terminal (a coordinator that is itself a worker) is not live, and not taken for a chat Run", async () => {
    const o = chatStub();
    o.runs = [{ id: "run_nested", handle: "structworker_1", workers: ["rid-app::/w/wt/app-9"] }, ...o.runs];
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: true, runId: "run_chat" });
  });

  it("a chat Run known before stands for 2 min while Orca cannot list its chats, not for ever: then the Push says why", async () => {
    const o = chatStub();
    const p = new OrcaPusher(o.run);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
    o.failing.add("agent list"); // and meanwhile the chat may have closed: it cannot be checked
    for (let t = 0; t < 100_000; t += 20_000) {
      vi.advanceTimersByTime(20_000);
      expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
    }
    // every lookup in between carried it on: the bound runs from when its chat was last seen open, not from the last lookup
    vi.advanceTimersByTime(25_000);
    expect(await send(p)).toEqual({ delivered: false, runId: null, reason: "could not ask Orca for its chats: orca agent list timed out" });
    expect(o.sends()).toHaveLength(6);
    // once the chats can be listed again it is found as before
    o.failing.clear();
    vi.advanceTimersByTime(2_500);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
  });

  for (const call of ["agent list", "repo list"])
    it(`a failed ${call} loses no terminal Run and keeps the chat Run it knew; a repo it cannot rule out says why, not none`, async () => {
      const o = chatStub();
      o.terminals = [{ handle: "term_t", connected: true, worktreePath: "/w/tandem" }];
      o.runs = [{ id: "run_term", handle: "term_t" }, ...o.runs];
      const p = new OrcaPusher(o.run);
      expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
      o.failing.add(call);
      vi.advanceTimersByTime(20_000);
      // the terminal coordinator does not depend on the chat lookup
      expect(await p.push("acme/tandem", 3, "feedback", "D1 answered")).toMatchObject({ delivered: true, runId: "run_term" });
      // the chat Run found before stands
      expect(await send(p)).toMatchObject({ delivered: true, runId: "run_chat" });
      // a fresh Pusher knows no chat Run: it says why instead of "no Run found", and still finds the terminal one
      const q = new OrcaPusher(o.run);
      const res = await send(q);
      expect(res).toMatchObject({ delivered: false, runId: null });
      expect(res.reason).toBe(`could not ask Orca for its chats: orca ${call} timed out`);
      expect(await q.push("acme/tandem", 3, "feedback", "D1 answered")).toMatchObject({ delivered: true, runId: "run_term" });
      // and it asks again soon
      o.failing.clear();
      vi.advanceTimersByTime(2_500);
      expect(await send(q)).toMatchObject({ delivered: true, runId: "run_chat" });
    });
});

describe("Start coordinator: the launched prompt comes from the workflow config (#33)", () => {
  const launches = (o: ReturnType<typeof orcaStub>) => o.calls.filter((c) => c[1] === "agent" && c[2] === "launch");

  it("launches the default coordinator skill with the Card numbers in the repo's checkout", async () => {
    expect(DEFAULT_WORKFLOW.coordinatorCommand).toBe("/aw-coordinate");
    const o = orcaStub();
    await new OrcaPusher(o.run).startCoordinator(repo, "/w/app", [7], DEFAULT_WORKFLOW.coordinatorCommand);
    expect(launches(o)).toEqual([["orca", "agent", "launch", "--agent", "claude", "--worktree", "path:/w/app", "--prompt", "/aw-coordinate #7", "--json"]]);
  });

  it("several Cards go into one prompt", () => {
    expect(coordinatorPrompt("/aw-coordinate", [105, 106])).toBe("/aw-coordinate #105 #106");
  });

  it("a renamed skill is a config change: the user's override is what gets launched", async () => {
    const o = orcaStub();
    await new OrcaPusher(o.run).startCoordinator(repo, "/w/app", [7, 9], mergeWorkflow({ coordinatorCommand: "/my-coordinator" }).coordinatorCommand);
    const args = launches(o)[0]!;
    expect(args[args.indexOf("--prompt") + 1]).toBe("/my-coordinator #7 #9");
  });

  it("an override that is blank or not text launches the default, never a prompt of bare numbers", () => {
    expect(coordinatorPrompt("  ", [7])).toBe("/aw-coordinate #7");
    expect(coordinatorPrompt(" /x ", [7])).toBe("/x #7");
    expect(coordinatorPrompt(42 as unknown as string, [7])).toBe("/aw-coordinate #7");
  });

  it("the Push subject and body do not carry the skill name: a rename leaves a running coordinator's contract alone", () => {
    expect(pushSubject("acme/app", 7, "feedback")).toBe("tandem push: acme/app#7 feedback");
    expect(pushSubject("acme/app", 7, "start")).toBe("tandem push: acme/app#7 start");
    expect(pushBody("acme/app", 7, "start", "build")).not.toMatch(/coordinate/);
    expect(pushBody("acme/app", 7, "feedback", "D1 answered")).not.toMatch(/coordinate/);
  });
});
