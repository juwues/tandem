// Push: tell the running coordinator (agent-workflow's /aw-coordinate) that Feedback arrived or a Card should start
// (ADR 0003). Tandem never types into terminals and never runs agents itself; it only sends an Orca
// orchestration message to the coordinator's Run, or launches a coordinator when the developer asks.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { DEFAULT_WORKFLOW } from "../core/config.ts";
import { NO_RUN } from "../core/types.ts";

/** The Run a Push for a repo is sent to: found at the moment of the Push, never shown as a state (#14). */
interface Coordinator {
  runId: string;
  repo: string;
  /** the coordinator's terminal; null for a coordinator that runs as an Orca chat (its Run has no `coordinator_handle`, #64) */
  terminal: string | null;
  /** the terminal's checkout, or the repo's main checkout where the chat is open */
  worktreePath: string;
  /** a chat Run: when its chat was last seen open (ms); carried over a failed chat lookup only for STALE_MS after it */
  seenAt?: number;
}

export type PushEvent = "feedback" | "start";

export interface PushResult {
  delivered: boolean;
  runId: string | null;
  reason: string | null;
}

export interface Pusher {
  /** local checkout paths Orca knows, per repo (to start a coordinator) */
  knownPaths(): Promise<Record<string, string>>;
  push(repo: string, number: number, event: PushEvent, text: string): Promise<PushResult>;
  /** `command`: the workflow config's `coordinatorCommand` */
  startCoordinator(repo: string, path: string, numbers: number[], command: string): Promise<void>;
}

/** Subject line a coordinator matches on: `tandem push: <owner/repo>#<n> <feedback|start>`. */
export const pushSubject = (repo: string, n: number, event: PushEvent) => `tandem push: ${repo}#${n} ${event}`;

/**
 * The prompt "Start coordinator" launches: the configured command, then the Card numbers. An override that is blank or not text
 * launches the default: a prompt of bare numbers would start an agent with no skill.
 */
export function coordinatorPrompt(command: string, numbers: number[]) {
  const cmd = (typeof command === "string" && command.trim()) || DEFAULT_WORKFLOW.coordinatorCommand;
  return `${cmd} ${numbers.map((n) => `#${n}`).join(" ")}`;
}

export function pushBody(repo: string, n: number, event: PushEvent, text: string) {
  return event === "feedback"
    ? `Feedback given on ${repo}#${n} (${text}). Sweep \`decide.sh status\` and resume the issue as for an answered decision.`
    : `The developer handed ${repo}#${n} to the agents: start its Next step (${text}) per the triage lane.`;
}

function slugFromRemote(url: string): string | null {
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url.trim());
  return m ? m[1]! : null;
}

/** The `orca` binary: injectable so tests never call the real one. */
export type Exec = (cmd: string, args: string[], opts?: { timeout?: number }) => Promise<{ stdout: string }>;

async function orca<T>(run: Exec, args: string[]): Promise<T> {
  const { stdout } = await run("orca", [...args, "--json"], { timeout: 15_000 });
  const parsed = JSON.parse(stdout) as { ok: boolean; result: T; error?: { message: string } };
  if (!parsed.ok) throw new Error(parsed.error?.message ?? `orca ${args.join(" ")} failed`);
  return parsed.result;
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Detected {
  at: number;
  value: Record<string, Coordinator>;
  paths: Record<string, string>;
  /** set when this is not a complete answer about now (Orca unreachable, or a Run could not be read): "none for a repo" is then not known */
  problem?: string;
}

const FRESH_MS = 15_000;
/** a lookup that could not finish is tried again this soon (not after FRESH_MS) */
const RETRY_MS = 2_000;
/** when Orca cannot be asked, the last answer stands this long: "could not ask" is not "none running" */
const STALE_MS = 120_000;
/** Runs read per lookup, newest first: run-list returns 10 without `--limit` (#64) */
export const RUN_LIMIT = 100;
/** worker rows read to tell a chat-coordinated Run's repo */
const WORKER_ROWS = 20;

/** Orca's repo id in a worktree id (`<repoId>::<path>`); a folder workspace has none */
const repoIdOf = (worktreeId: string | null | undefined) => (worktreeId?.includes("::") ? worktreeId.slice(0, worktreeId.indexOf("::")) : null);

function mostFrequent(ids: (string | null)[]): string | null {
  const n = new Map<string, number>();
  for (const id of ids) if (id) n.set(id, (n.get(id) ?? 0) + 1);
  let best: string | null = null;
  for (const [id, k] of n) if (best === null || k > n.get(best)!) best = id;
  return best;
}

/**
 * Finds the Run to send to, only when a Push is sent (and the checkout paths Orca knows, for Settings). The Board never shows
 * whether a coordinator runs (#14): the lookup can miss one. A lookup that fails keeps the last answer instead of turning into "none found".
 *
 * Two kinds of coordinator (ADR 0003): one in a terminal (its Run's `coordinator_handle` is that terminal, live while it is connected), and
 * one in an Orca chat (#64): its Run has no handle, and Orca does not tell an outside caller which chat it is. Such a Run belongs to the repo
 * its workers' worktrees are in, and counts as live while a chat is open in that repo's main checkout. The newest live Run per repo wins.
 */
export class OrcaPusher implements Pusher {
  private cache: Detected | null = null;
  private inflight: Promise<Detected> | null = null;
  private slugs = new Map<string, string | null>();
  /** run id -> Orca repo id of its workers; fixed for a Run's life, so it is asked once (worker-list is one `orca` call per Run) */
  private runRepos = new Map<string, string>();

  constructor(private run: Exec = promisify(execFile) as Exec) {}

  private async slug(path: string) {
    if (!this.slugs.has(path)) {
      try {
        const { stdout } = await this.run("git", ["-C", path, "remote", "get-url", "origin"]);
        this.slugs.set(path, slugFromRemote(stdout));
      } catch {
        this.slugs.set(path, null);
      }
    }
    return this.slugs.get(path) ?? null;
  }

  /** Orca repo id -> its main checkout, for each repo with a chat open there (a coordinator runs in the main checkout, its workers in worktrees) */
  private async chatCheckouts() {
    const [agents, repos] = await Promise.all([
      orca<{ agents: { kind: string; worktreeId?: string | null }[] }>(this.run, ["agent", "list"]),
      orca<{ repos: { id: string; path: string }[] }>(this.run, ["repo", "list"]),
    ]);
    const open = new Set(agents.agents.filter((a) => a.kind === "chat" && a.worktreeId).map((a) => a.worktreeId!));
    const out = new Map<string, string>();
    for (const r of repos.repos) if (open.has(`${r.id}::${r.path}`)) out.set(r.id, r.path);
    return out;
  }

  /** Ask Orca. Throws when it cannot be asked at all; a Run it cannot read keeps its previous answer. */
  private async detect(): Promise<Detected> {
    const terms = await orca<{ terminals: { handle: string; connected: boolean; worktreePath: string }[] }>(this.run, ["terminal", "list"]);
    const paths: Record<string, string> = {};
    for (const t of terms.terminals) {
      const s = await this.slug(t.worktreePath);
      // the main checkout, not an Orca worktree, is where a coordinator belongs
      if (s && (!paths[s] || t.worktreePath.length < paths[s]!.length)) paths[s] = t.worktreePath;
    }
    const live = new Map(terms.terminals.filter((t) => t.connected).map((t) => [t.handle, t]));
    // --full carries each Run's coordinator_handle (no run-show per Run)
    const runs = await orca<{ runs: { id: string; coordinator_handle?: string | null }[] }>(this.run, ["orchestration", "run-list", "--limit", String(RUN_LIMIT), "--full"]);
    const value: Record<string, Coordinator> = {};
    let unread: string | undefined;
    /** asked only once a Run without a handle comes up */
    let chats: { main: Map<string, string>; repos: Set<string>; failed: boolean } | null = null;
    for (const r of runs.runs) {
      // run-list is newest first: the first live Run per repo wins
      const handle = r.coordinator_handle ?? null;
      if (handle) {
        // a terminal coordinator; a handle that is no connected terminal (gone, or a coordinator that is itself a worker) is not live
        const t = live.get(handle);
        if (!t) continue;
        const repo = await this.slug(t.worktreePath);
        if (repo && !value[repo]) value[repo] = { runId: r.id, repo, terminal: t.handle, worktreePath: t.worktreePath };
        continue;
      }
      if (!chats) {
        let failure: unknown;
        const main = await this.chatCheckouts().catch((e) => ((failure = e), undefined));
        if (!main) {
          // the terminal Runs do not depend on this: they stand, and the chat Runs known before stand (added below, after newer Runs)
          unread ??= `could not ask Orca for its chats: ${reasonOf(failure)}`;
          chats = { main: new Map(), repos: new Set(), failed: true };
          continue;
        }
        const repos = new Set<string>();
        for (const path of main.values()) {
          const s = await this.slug(path);
          if (s) repos.add(s);
        }
        chats = { main, repos, failed: false };
      }
      if (chats.failed) continue;
      // every repo with an open chat has its Run: older Runs are not asked about
      if ([...chats.repos].every((s) => value[s])) continue;
      let repoId = this.runRepos.get(r.id);
      if (!repoId) {
        let failure: unknown;
        const ws = await orca<{ workers: { resource?: { worktreeId?: string | null } | null }[] }>(this.run, ["orchestration", "worker-list", "--run", r.id, "--limit", String(WORKER_ROWS), "--full"]).catch((e) => ((failure = e), undefined));
        if (ws === undefined) {
          unread ??= `could not read Orca Run ${r.id}: ${reasonOf(failure)}`;
          // could not read this Run: what we knew about it stands while its chat is still open
          const open = new Set(chats.main.values());
          const known = Object.values(this.cache?.value ?? {}).find((c) => c.runId === r.id && c.terminal === null && open.has(c.worktreePath));
          if (known && !value[known.repo]) value[known.repo] = { ...known, seenAt: Date.now() }; // its chat was just seen open
          continue;
        }
        // a Run with no workers yet belongs to no repo (asked again on the next lookup)
        repoId = mostFrequent(ws.workers.map((w) => repoIdOf(w.resource?.worktreeId))) ?? undefined;
        if (!repoId) continue;
        this.runRepos.set(r.id, repoId);
      }
      const main = chats.main.get(repoId);
      if (!main) continue;
      const repo = await this.slug(main);
      if (repo && !value[repo]) value[repo] = { runId: r.id, repo, terminal: null, worktreePath: main, seenAt: Date.now() };
    }
    // a chat that cannot be checked stands only as long as an unreachable Orca's last answer does: then the Push says why
    if (chats?.failed) for (const c of Object.values(this.cache?.value ?? {})) if (c.terminal === null && Date.now() - (c.seenAt ?? 0) < STALE_MS && !value[c.repo]) value[c.repo] = c;
    return { at: unread ? Date.now() - FRESH_MS + RETRY_MS : Date.now(), value, paths, problem: unread };
  }

  /** The current answer. One lookup at a time; `fresh` skips the cache. A last answer that stands in for a failed lookup carries `problem`. Throws only when Orca cannot be asked and there is no recent answer. */
  private detected(fresh = false): Promise<Detected> {
    if (!fresh && this.cache && Date.now() - this.cache.at < FRESH_MS) return Promise.resolve(this.cache);
    this.inflight ??= this.detect()
      .then(
        (d) => (this.cache = d),
        (e) => {
          if (this.cache && Date.now() - this.cache.at < STALE_MS) return { ...this.cache, problem: `could not reach Orca: ${reasonOf(e)}` };
          throw e;
        },
      )
      .finally(() => (this.inflight = null));
    return this.inflight;
  }

  async knownPaths() {
    try {
      return (await this.detected()).paths;
    } catch {
      return {};
    }
  }

  async push(repo: string, number: number, event: PushEvent, text: string): Promise<PushResult> {
    let d: Detected;
    try {
      d = await this.detected();
      // none in the cache: ask Orca once more before saying no Run was found
      if (!d.value[repo]) d = await this.detected(true);
    } catch (e) {
      return { delivered: false, runId: null, reason: `could not reach Orca: ${reasonOf(e)}` };
    }
    const c = d.value[repo];
    // "no Run found" only from a complete answer: a stale or partial one cannot rule a Run out
    if (!c) return { delivered: false, runId: null, reason: d.problem ?? NO_RUN };
    await orca(this.run, ["orchestration", "send", "--to", `run:${c.runId}`, "--type", "status", "--subject", pushSubject(repo, number, event), "--body", pushBody(repo, number, event, text)]);
    return { delivered: true, runId: c.runId, reason: null };
  }

  async startCoordinator(repo: string, path: string, numbers: number[], command: string) {
    this.cache = null;
    await orca(this.run, ["agent", "launch", "--agent", "claude", "--worktree", `path:${path}`, "--prompt", coordinatorPrompt(command, numbers)]);
  }
}

/** Test and demo double: records pushes; a Run to send to exists for the repos in `live`. */
export class FakePusher implements Pusher {
  sent: { repo: string; number: number; event: PushEvent; text: string }[] = [];
  private initial: string[];
  constructor(public live = new Set<string>()) {
    this.initial = [...live];
  }
  /** Back to the boot state: the starting Runs, nothing sent. */
  reset() {
    this.live = new Set(this.initial);
    this.sent = [];
  }
  async knownPaths() {
    return Object.fromEntries([...this.live].map((repo) => [repo, `/tmp/${repo}`]));
  }
  async push(repo: string, number: number, event: PushEvent, text: string): Promise<PushResult> {
    if (!this.live.has(repo)) return { delivered: false, runId: null, reason: NO_RUN };
    this.sent.push({ repo, number, event, text });
    return { delivered: true, runId: `run_fake_${repo}`, reason: null };
  }
  async startCoordinator(repo: string) {
    this.live.add(repo);
  }
}
