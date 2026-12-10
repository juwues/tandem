import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_RUN } from "../core/types.ts";
import { DEFAULT_WORKFLOW, mergeWorkflow } from "../core/config.ts";
import { coordinatorPrompt, OrcaPusher, pushBody, pushMessage, pushSubject, runsDir, type Exec } from "./push.ts";

const CHAT = "01560542-350c-4c01-957f-2ec456088e45";
const OTHER = "10b7b2d3-e925-4592-ae9b-be74de35f110";

/** A stubbed `orca` + `git`: the Orca CLI is never called for real. */
function orcaStub() {
  const calls: string[][] = [];
  const s = {
    calls,
    /** terminal handle -> its worktree (for the checkout paths only) */
    terminals: [{ handle: "term_kan", connected: true, worktreePath: "/w/app" }] as { handle: string; connected: boolean; worktreePath: string }[],
    /** what `orca agent list` lists: chats and terminal agents, ids without the `orca_session_id:` prefix, as Orca prints them */
    agents: [{ orcaSessionId: CHAT, kind: "chat" }] as { orcaSessionId: string | null; kind: string }[],
    /** `<command> <sub>` -> the error the call fails with; `exit` = like Orca: exit 1 with its JSON error on stdout */
    failing: new Map<string, { exit?: true; message: string }>(),
    remotes: { "/w/app": "git@github.com:acme/app.git", "/w/tandem": "https://github.com/acme/tandem" } as Record<string, string>,
    sends: () => calls.filter((c) => c[1] === "agent" && c[2] === "send"),
    count: (key: string) => calls.filter((c) => c.slice(1, 3).join(" ") === key).length,
    run: (async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "git") return { stdout: s.remotes[args[1]!] ?? "" };
      const key = args.slice(0, 2).join(" ");
      const fail = s.failing.get(key);
      if (fail?.exit) throw Object.assign(new Error(`Command failed: orca ${args.join(" ")}`), { code: 1, stdout: JSON.stringify({ ok: false, error: { code: "x", message: fail.message } }) });
      if (fail) throw new Error(fail.message);
      const ok = (result: unknown) => ({ stdout: JSON.stringify({ ok: true, result }) });
      if (key === "terminal list") return ok({ terminals: s.terminals });
      if (key === "agent list") return ok({ agents: s.agents });
      if (key === "agent send") return ok({ requestId: "req_1", accepted: true });
      if (key === "orchestration send") throw new Error("contract v1 Push: Orca refuses it from a process without a terminal");
      return ok({});
    }) as Exec,
  };
  return s;
}

let dir: string;
const reg = (file: string, r: Record<string, unknown> | string) => writeFileSync(join(dir, file), typeof r === "string" ? r : JSON.stringify(r));
const registration = (run: string, sid: string, written: string, r = "acme/app") => reg(`${run}.json`, { run, repo: r, orca_session_id: sid, written });

const repo = "acme/app";
const pusher = (o: ReturnType<typeof orcaStub>) => new OrcaPusher(o.run, { runsDir: dir });
const send = (p: OrcaPusher, event: "feedback" | "start" = "feedback") => p.push(repo, 7, event, "D1 answered");
const sendArgs = (sid: string, event: "feedback" | "start" = "feedback") => ["orca", "agent", "send", `orca_session_id:${sid}`, pushMessage(repo, 7, event, "D1 answered"), "--json"];

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
  dir = mkdtempSync(join(tmpdir(), "tandem-runs-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("the Push is a chat message to the coordinator the repo's registration names (contract v2, #66)", () => {
  it("sends one message to the registered chat: first line the subject, then the body; the Run is the registration's", async () => {
    registration("run_a", CHAT, "2026-12-10T09:34:11Z");
    const o = orcaStub();
    expect(await send(pusher(o))).toEqual({ delivered: true, runId: "run_a", reason: null });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
    expect(pushMessage(repo, 7, "feedback", "D1 answered")).toBe(`tandem push: acme/app#7 feedback\n${pushBody(repo, 7, "feedback", "D1 answered")}`);
    // never the v1 path, never --now (it queues behind a busy turn, like the developer's own message)
    expect(o.calls.some((c) => c[1] === "orchestration")).toBe(false);
    expect(o.sends()[0]).not.toContain("--now");
  });

  it("a start goes the same way, with its own subject", async () => {
    registration("run_a", CHAT, "2026-12-10T09:34:11Z");
    const o = orcaStub();
    expect(await send(pusher(o), "start")).toMatchObject({ delivered: true });
    expect(o.sends()).toEqual([sendArgs(CHAT, "start")]);
    expect(o.sends()[0]![4]!.split("\n")[0]).toBe("tandem push: acme/app#7 start");
  });

  it("an id written with the `orca_session_id:` prefix is the same chat: listed, and sent with one prefix", async () => {
    registration("run_a", `orca_session_id:${CHAT}`, "2026-12-10T09:34:11Z");
    const o = orcaStub();
    expect(await send(pusher(o))).toMatchObject({ delivered: true });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
  });

  it("several registrations of the repo: the newest `written` of the listed chats wins", async () => {
    registration("run_old", OTHER, "2026-12-10T08:00:00Z");
    registration("run_new", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.agents.push({ orcaSessionId: OTHER, kind: "chat" });
    expect(await send(pusher(o))).toMatchObject({ delivered: true, runId: "run_new" });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
  });

  it("a newer registration whose chat is gone (a killed coordinator's file) is skipped: the older listed one gets it", async () => {
    registration("run_dead", OTHER, "2026-12-10T11:00:00Z");
    registration("run_live", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    expect(await send(pusher(o))).toMatchObject({ delivered: true, runId: "run_live" });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
  });

  it("a registration for another repo is never used, whatever is listed: nothing is sent", async () => {
    registration("run_b", CHAT, "2026-12-10T09:00:00Z", "acme/tandem");
    const o = orcaStub();
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.sends()).toEqual([]);
  });

  it("the repo is matched without regard to case (GitHub's names are not case-sensitive)", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z", "Acme/App");
    const o = orcaStub();
    expect(await send(pusher(o))).toMatchObject({ delivered: true, runId: "run_a" });
  });

  it("no registration at all (no directory): no Run, nothing sent, Orca not even asked", async () => {
    rmSync(dir, { recursive: true, force: true });
    const o = orcaStub();
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.calls).toEqual([]);
  });

  it("every registered chat gone: no Run, nothing sent", async () => {
    registration("run_dead", OTHER, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.sends()).toEqual([]);
  });

  it("a terminal agent's id is not a chat to message (agent send refuses terminals): skipped", async () => {
    registration("run_t", OTHER, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.agents = [{ orcaSessionId: OTHER, kind: "terminal" }];
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: null, reason: NO_RUN });
    expect(o.sends()).toEqual([]);
  });

  it("ignores what does not parse or lacks a field, and files that are not .json; a good file next to them still counts", async () => {
    reg("broken.json", "{ not json");
    reg("array.json", "[1]");
    reg("partial.json", { run: "run_p", repo, written: "2026-12-10T11:00:00Z" });
    reg("badtime.json", { run: "run_t", repo, orca_session_id: OTHER, written: "yesterday" });
    reg("badid.json", { run: "run_i", repo, orca_session_id: "x; rm -rf ~", written: "2026-12-10T11:00:00Z" });
    reg("run_txt.txt", JSON.stringify({ run: "run_txt", repo, orca_session_id: OTHER, written: "2026-12-10T11:00:00Z" }));
    reg(".register.abc123", JSON.stringify({ run: "run_tmp", repo, orca_session_id: OTHER, written: "2026-12-10T11:00:00Z" }));
    mkdirSync(join(dir, "sub.json"));
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.agents.push({ orcaSessionId: OTHER, kind: "chat" });
    expect(await send(pusher(o))).toMatchObject({ delivered: true, runId: "run_a" });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
  });

  it("reads the registrations again on every Push: one written since the last Push is found", async () => {
    const o = orcaStub();
    const p = pusher(o);
    expect(await send(p)).toMatchObject({ delivered: false, reason: NO_RUN });
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_a" });
  });

  it("reads WF_RUNS_DIR from the environment, else ~/.claude/aw-runs", () => {
    vi.stubEnv("WF_RUNS_DIR", "/x/runs");
    expect(runsDir()).toBe("/x/runs");
    vi.stubEnv("WF_RUNS_DIR", "");
    vi.stubEnv("HOME", "/home/me");
    expect(runsDir()).toMatch(/\/\.claude\/aw-runs$/);
  });

  it("the default directory follows WF_RUNS_DIR at the moment of the Push", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    vi.stubEnv("WF_RUNS_DIR", dir);
    const o = orcaStub();
    expect(await send(new OrcaPusher(o.run))).toMatchObject({ delivered: true, runId: "run_a" });
  });
});

describe("asking Orca which chats are open (`orca agent list`)", () => {
  it("one list serves the Pushes of 15 s (Hand to agent sends many at once): concurrent Pushes share one call", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    const p = pusher(o);
    await Promise.all([send(p), send(p), send(p)]);
    expect(o.count("agent list")).toBe(1);
    expect(o.count("agent send")).toBe(3);
    await send(p);
    expect(o.count("agent list")).toBe(1);
    vi.advanceTimersByTime(16_000);
    await send(p);
    expect(o.count("agent list")).toBe(2);
  });

  it("a cached list that misses the chat is asked again before saying none: a coordinator opened since the last look is found", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.agents = [];
    const p = pusher(o);
    expect(await send(p)).toMatchObject({ delivered: false, reason: NO_RUN });
    expect(o.count("agent list")).toBe(1);
    o.agents = [{ orcaSessionId: CHAT, kind: "chat" }];
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_a" });
    expect(o.count("agent list")).toBe(2);
  });

  it("Orca unreachable with no list: says it cannot reach Orca (not none), sends nothing, offers no start", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.failing.set("agent list", { message: "orca agent list timed out" });
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: null, reason: "could not reach Orca: orca agent list timed out" });
    expect(o.sends()).toEqual([]);
  });

  it("Orca unreachable: a list from the last 2 min stands (the Push goes out), an older one does not", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    const p = pusher(o);
    await send(p);
    o.failing.set("agent list", { message: "orca agent list timed out" });
    vi.advanceTimersByTime(60_000);
    expect(await send(p)).toMatchObject({ delivered: true, runId: "run_a" });
    vi.advanceTimersByTime(70_000);
    expect(await send(p)).toEqual({ delivered: false, runId: null, reason: "could not reach Orca: orca agent list timed out" });
    expect(o.count("agent send")).toBe(2);
  });

  it("Orca's own error message, not the shell's, when the call exits non-zero with its JSON", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.failing.set("agent list", { exit: true, message: "Orca is not running" });
    expect(await send(pusher(o))).toMatchObject({ delivered: false, reason: "could not reach Orca: Orca is not running" });
  });
});

describe("a send that fails", () => {
  it("says not pushed with Orca's error and sends to no other chat (another chat coordinates other issues)", async () => {
    registration("run_new", CHAT, "2026-12-10T09:00:00Z");
    registration("run_old", OTHER, "2026-12-10T08:00:00Z");
    const o = orcaStub();
    o.agents.push({ orcaSessionId: OTHER, kind: "chat" });
    o.failing.set("agent send", { exit: true, message: "No agent orca_session_id:x on this Orca." });
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: "run_new", reason: "Orca did not take the message: No agent orca_session_id:x on this Orca." });
    expect(o.sends()).toEqual([sendArgs(CHAT)]);
  });

  it("a send that times out is not sent again (it may have arrived): one call, the reason says so", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.failing.set("agent send", { message: "spawn orca ETIMEDOUT" });
    expect(await send(pusher(o))).toEqual({ delivered: false, runId: "run_a", reason: "Orca did not take the message: spawn orca ETIMEDOUT" });
    expect(o.count("agent send")).toBe(1);
  });

  it("the reason is never the no-Run reason: no Start coordinator is offered for a chat that exists", async () => {
    registration("run_a", CHAT, "2026-12-10T09:00:00Z");
    const o = orcaStub();
    o.failing.set("agent send", { message: "boom" });
    expect((await send(pusher(o))).reason).not.toBe(NO_RUN);
  });
});

describe("the checkout paths (Settings, Start coordinator)", () => {
  it("knows the main checkout of each repo from Orca's terminals", async () => {
    const o = orcaStub();
    o.terminals.push({ handle: "term_w", connected: true, worktreePath: "/w/app/wt" }, { handle: "term_t", connected: true, worktreePath: "/w/tandem" });
    o.remotes["/w/app/wt"] = o.remotes["/w/app"]!;
    expect(await pusher(o).knownPaths()).toEqual({ [repo]: "/w/app", "acme/tandem": "/w/tandem" });
  });

  it("concurrent lookups share one; Orca unreachable gives none", async () => {
    const o = orcaStub();
    const p = pusher(o);
    await Promise.all([p.knownPaths(), p.knownPaths()]);
    expect(o.count("terminal list")).toBe(1);
    o.failing.set("terminal list", { message: "down" });
    vi.advanceTimersByTime(16_000);
    expect(await p.knownPaths()).toEqual({ [repo]: "/w/app" });
    vi.advanceTimersByTime(130_000);
    expect(await p.knownPaths()).toEqual({});
  });
});

describe("Start coordinator: the launched prompt comes from the workflow config (#33)", () => {
  const launches = (o: ReturnType<typeof orcaStub>) => o.calls.filter((c) => c[1] === "agent" && c[2] === "launch");

  it("launches the default coordinator skill with the Card numbers in the repo's checkout", async () => {
    expect(DEFAULT_WORKFLOW.coordinatorCommand).toBe("/aw-coordinate");
    const o = orcaStub();
    await pusher(o).startCoordinator(repo, "/w/app", [7], DEFAULT_WORKFLOW.coordinatorCommand);
    expect(launches(o)).toEqual([["orca", "agent", "launch", "--agent", "claude", "--worktree", "path:/w/app", "--prompt", "/aw-coordinate #7", "--json"]]);
  });

  it("several Cards go into one prompt", () => {
    expect(coordinatorPrompt("/aw-coordinate", [105, 106])).toBe("/aw-coordinate #105 #106");
  });

  it("a renamed skill is a config change: the user's override is what gets launched", async () => {
    const o = orcaStub();
    await pusher(o).startCoordinator(repo, "/w/app", [7, 9], mergeWorkflow({ coordinatorCommand: "/my-coordinator" }).coordinatorCommand);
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
