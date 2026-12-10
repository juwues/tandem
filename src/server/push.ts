// Push: tell the running coordinator (agent-workflow's /aw-coordinate) that Feedback arrived or a Card should start
// (ADR 0003, board client contract v2). Tandem never types into terminals and never runs agents itself: it sends one chat
// message to the coordinator chat the repo's registration names, or launches a coordinator when the developer asks.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { DEFAULT_WORKFLOW } from "../core/config.ts";
import { parseRegistration, pickRegistration, type Registration } from "../core/contract.ts";
import { NO_RUN } from "../core/types.ts";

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

/** The chat message of a Push (contract v2): the subject as its first line, the body after it. */
export const pushMessage = (repo: string, n: number, event: PushEvent, text: string) => `${pushSubject(repo, n, event)}\n${pushBody(repo, n, event, text)}`;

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

/** Orca's own message from its JSON answer, if the text is one. */
function orcaError(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as { ok?: boolean; error?: { message?: unknown } };
    return parsed.ok === false && typeof parsed.error?.message === "string" ? parsed.error.message : null;
  } catch {
    return null;
  }
}

async function orca<T>(run: Exec, args: string[]): Promise<T> {
  let stdout: string;
  try {
    ({ stdout } = await run("orca", [...args, "--json"], { timeout: 15_000 }));
  } catch (e) {
    // a refused call exits 1 with its JSON on stdout: its message, not "Command failed: orca … <the whole message text>"
    const out = (e as { stdout?: unknown }).stdout;
    const message = typeof out === "string" ? orcaError(out) : null;
    throw message ? new Error(message) : e;
  }
  const parsed = JSON.parse(stdout) as { ok: boolean; result: T; error?: { message: string } };
  if (!parsed.ok) throw new Error(parsed.error?.message ?? `orca ${args.join(" ")} failed`);
  return parsed.result;
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Where coordinators register (contract v2): `WF_RUNS_DIR` from the environment only, else `~/.claude/aw-runs`. */
export const runsDir = () => process.env.WF_RUNS_DIR || join(homedir(), ".claude", "aw-runs");

/** Every registration in `dir` that parses; none when the directory is missing or unreadable. Tandem never writes or deletes one. */
async function readRegistrations(dir: string): Promise<Registration[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const regs = await Promise.all(
    names
      // register.sh's temp files start with a dot
      .filter((n) => n.endsWith(".json") && !n.startsWith("."))
      .map((n) => readFile(join(dir, n), "utf8").then(parseRegistration, () => null)),
  );
  return regs.filter((r): r is Registration => r !== null);
}

/** One answer from Orca, cached: `problem` is set when it is an older answer standing in for a call that failed. */
interface Answer<T> {
  at: number;
  value: T;
  problem?: string;
}

const FRESH_MS = 15_000;
/** when Orca cannot be asked, the last answer stands this long: "could not ask" is not "none" */
const STALE_MS = 120_000;

/** A cached Orca call: one at a time, fresh for FRESH_MS, the last answer standing in for a failed call up to STALE_MS. */
class Cached<T> {
  private last: Answer<T> | null = null;
  private inflight: Promise<Answer<T>> | null = null;
  constructor(private ask: () => Promise<T>) {}

  /** the last answer Orca gave, if any */
  get current() {
    return this.last;
  }

  /** `fresh` skips the cache. Throws only when Orca cannot be asked and there is no recent answer. */
  get(fresh = false): Promise<Answer<T>> {
    if (!fresh && this.last && Date.now() - this.last.at < FRESH_MS) return Promise.resolve(this.last);
    this.inflight ??= this.ask()
      .then(
        (value) => (this.last = { at: Date.now(), value }),
        (e) => {
          if (this.last && Date.now() - this.last.at < STALE_MS) return { ...this.last, problem: `could not reach Orca: ${reasonOf(e)}` };
          throw e;
        },
      )
      .finally(() => (this.inflight = null));
    return this.inflight;
  }
}

/**
 * The Push of contract v2 (#66): the coordinator chat comes from the registrations a coordinator writes
 * (`${WF_RUNS_DIR:-~/.claude/aw-runs}/<run_id>.json`), never from guessing; `orca agent list` says which of them are still open,
 * and `orca agent send` delivers. That needs no Orca terminal, so it works from the launchd agent, and it wakes the chat like the
 * developer's own message. The Board never shows whether a coordinator runs (#14): "no coordinator chat registered" is a fact
 * about one Push.
 */
export class OrcaPusher implements Pusher {
  private slugs = new Map<string, string | null>();
  /** session ids of the open chats */
  private chats: Cached<Set<string>>;
  /** repo -> its main checkout, from Orca's terminals */
  private paths: Cached<Record<string, string>>;

  constructor(
    private run: Exec = promisify(execFile) as Exec,
    private opts: { runsDir?: string } = {},
  ) {
    this.chats = new Cached(async () => {
      const { agents } = await orca<{ agents: { orcaSessionId?: string | null; kind?: string }[] }>(this.run, ["agent", "list"]);
      // only a chat can be messaged: `orca agent send` refuses a terminal agent
      return new Set(agents.filter((a) => a.kind === "chat" && a.orcaSessionId).map((a) => a.orcaSessionId!.replace(/^orca_session_id:/, "")));
    });
    this.paths = new Cached(async () => {
      const terms = await orca<{ terminals: { worktreePath: string }[] }>(this.run, ["terminal", "list"]);
      const paths: Record<string, string> = {};
      for (const t of terms.terminals) {
        const s = await this.slug(t.worktreePath);
        // the main checkout, not an Orca worktree, is where a coordinator belongs
        if (s && (!paths[s] || t.worktreePath.length < paths[s]!.length)) paths[s] = t.worktreePath;
      }
      return paths;
    });
  }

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

  async knownPaths() {
    try {
      return (await this.paths.get()).value;
    } catch {
      return {};
    }
  }

  async push(repo: string, number: number, event: PushEvent, text: string): Promise<PushResult> {
    const regs = (await readRegistrations(this.opts.runsDir ?? runsDir())).filter((r) => r.repo.toLowerCase() === repo.toLowerCase());
    // no registration: nothing to send to, and nothing to ask Orca
    if (!regs.length) return { delivered: false, runId: null, reason: NO_RUN };
    let chosen: Registration | null;
    let listed: Answer<Set<string>>;
    try {
      const before = this.chats.current;
      listed = await this.chats.get();
      chosen = pickRegistration(regs, repo, listed.value);
      // a cached list that misses the chat: ask once more before saying none (a coordinator opened since the last look)
      if (!chosen && listed === before) {
        listed = await this.chats.get(true);
        chosen = pickRegistration(regs, repo, listed.value);
      }
    } catch (e) {
      return { delivered: false, runId: null, reason: `could not reach Orca: ${reasonOf(e)}` };
    }
    // "none" only from a list Orca just gave: an older one standing in for a failed call cannot rule a chat out
    if (!chosen) return { delivered: false, runId: null, reason: listed.problem ?? NO_RUN };
    try {
      // one message to this chat only: a failed send never goes to another chat (it coordinates other issues), and is not retried (it may have arrived)
      await orca(this.run, ["agent", "send", `orca_session_id:${chosen.orcaSessionId}`, pushMessage(repo, number, event, text)]);
    } catch (e) {
      return { delivered: false, runId: chosen.run, reason: `Orca did not take the message: ${reasonOf(e)}` };
    }
    return { delivered: true, runId: chosen.run, reason: null };
  }

  async startCoordinator(repo: string, path: string, numbers: number[], command: string) {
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
