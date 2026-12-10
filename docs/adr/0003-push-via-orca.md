# 0003: Push via an Orca orchestration message to the coordinator's Run

Status: accepted, 2026-11-04

## Context

Tandem has no agent operations layer. Feedback must reach the running `/orchestrate-gh-issues` coordinator without typing into terminals and without changing the developer's Orca or Claude Code setup.

## Decision

- **Find the coordinator**: `orca terminal list` (connected terminals and their worktree paths), `orca orchestration run-list` (newest first) and `run-show --full` (`coordinator_handle`). A Run whose coordinator terminal is connected belongs to the repo of that terminal's checkout (`git remote get-url origin`). The newest live Run per repo wins. Cached for 15 s, one lookup at a time. Since 2026-11-24 (#14) the lookup runs only when a Push is sent (and for the checkout paths in Settings): the Board no longer shows whether a coordinator is running, because the lookup can miss one (a coordinator in a structure it does not recognise) and a wrong claim invites starting a second. A Run's `coordinator_handle` never changes, so `run-show` is asked once per Run (it was one `orca` call per Run on every look: 2-15 s under load, and a call that timed out counted as "none running"). A lookup that cannot finish keeps the last answer (a Run that cannot be read keeps its own, retried after 2 s; an unreachable Orca stands for 2 min); Push asks Orca once more before saying none, and says "none running" only from a complete answer: when Orca cannot be reached, or a Run could not be read (so a coordinator may be among them), it says "could not reach Orca" / "could not read Orca Run …" instead.
- **Push**: `orca orchestration send --to run:<id> --type status --subject "tandem push: <owner/repo>#<n> <feedback|start>" --body …`. Orca wakes the coordinator, which sweeps `decide.sh status` (feedback) or starts the Card's Next step (start). The subject format is the contract with agent-workflow.
- **No Run found**: the Push reports "not pushed: no Orca Run found for <repo>" as a fact about that Push, and its toast offers "Start coordinator" (also in the command palette for a Card that awaits pickup): `orca agent launch --agent claude --worktree path:<checkout> --prompt "/orchestrate-gh-issues #<n>"`. The checkout comes from Orca's known terminals or the path in Settings. The Card itself only shows "Feedback given, awaiting pickup" (an answered but unresolved decision request on GitHub).
- Push is on by default and can be switched off per piece of Feedback. The Feedback itself always lands on GitHub, so nothing is lost when a Push fails.

## Consequences

- Coordinators must handle `tandem push:` messages (agent-workflow issue).
- A coordinator that ran `/clear` but kept its terminal still counts as live. Its Run then gets the message, and the next real coordinator sweep picks the Feedback up from GitHub anyway.

## Note, 2026-11-27 (#33)

agent-workflow renamed its skills with an `aw-` prefix (agent-workflow#29): the coordinator skill named `/orchestrate-gh-issues` above is now `/aw-coordinate` (renamed again from `/aw-orchestrate`, agent-workflow#50). The decision stands. "Start coordinator" no longer hard-codes the name: it launches `<coordinatorCommand> #<n>`, where `coordinatorCommand` is a field of the workflow config (`DEFAULT_WORKFLOW` in `src/core/config.ts`, default `/aw-coordinate`; `~/.tandem/state.json` key `workflow` overrides it, ADR 0004), so the next rename is a config change. The Push subject `tandem push: <owner/repo>#<n> <feedback|start>` does not carry the skill name and is unchanged.

## Note, 2026-11-27 (#32)

The Push subject and the launch prompt are part of agent-workflow's board client contract v1 (`docs/contract.md`, "Push and launch"), which Tandem pins (ADR 0004, note of the same day).

## Note, 2026-12-10 (#64)

A coordinator that runs as an Orca chat (the default for new agent tabs) has no terminal: its Run's `coordinator_handle` is null, so the lookup above found no Run and no Push went out, while Focus's receipt still said "The agent goes on with your answer". Orca does not tell an outside caller which chat coordinates a Run (`run-current --from orca_session_id:<chat>` is refused). The lookup now:

- reads every Run's handle from one `orchestration run-list --limit 100 --full` (no `run-show` per Run; without `--limit` Orca returns only the newest 10);
- keeps the terminal rule for a Run whose handle is a connected terminal;
- takes a Run with no handle as a chat coordinator's: its repo is the Orca repo id most of its workers' worktrees are in (`orchestration worker-list --run <id> --full`, `resource.worktreeId` = `<repoId>::<path>`, asked once per Run), and it counts as live while a chat (`agent list`, kind `chat`) is open at that repo's main checkout (`repo list`). The newest live Run per repo still wins. `agent list`, `repo list` and `worker-list` are asked only when a Run has no handle, and `worker-list` only until every repo with an open chat has its Run. A `worker-list` that fails is what a failed `run-show` was: "could not read Orca Run …", the Run's last answer stands while its chat is open, retried after 2 s. A failed `agent list` or `repo list` does not touch the terminal Runs: they stand, the chat Runs known before stand for up to 2 min after their chat was last seen open (as an unreachable Orca's last answer does), and a repo with neither says "could not ask Orca for its chats …" instead of "no Orca Run found".

Accepted: a chat open in the main checkout that is not the coordinator makes the newest Run of that repo look live (the same class as a terminal that ran `/clear`, above). Focus's receipt now says per answer when its Push did not go out ("Not pushed (<why>): it waits on GitHub for the coordinator") and claims "The agents take it from here" only when every answer was pushed.

Open: Orca's `send` help says "Status never wakes". Whether a `--type status` to `run:<id>` wakes a chat coordinator is not verified (it needs a send to a real Run); the type belongs to the board client contract.

## Note, 2026-12-10 (#66): contract v2, the Push is a chat message

Supersedes "Find the coordinator", "Push" and the #64 note above. The `orchestration send --to run:<id> --type status` Push never reached a coordinator from the installed Tandem: Orca refuses it from a process without an Orca terminal (`no_active_sender_terminal`; the launchd agent has none), and a status mail never wakes the coordinator anyway (#66, D1). The developer chose (D2: 1A 2A) a chat message to a chat the coordinator registers; agent-workflow made that its board client contract v2 (juwues/agent-workflow#211, `docs/contract.md` "Push and launch"), which Tandem pins.

- **Find the coordinator**: a coordinator in an Orca chat writes `${WF_RUNS_DIR:-~/.claude/aw-runs}/<run_id>.json` (`{run, repo, orca_session_id, written}`; agent-workflow `register.sh`). At each Push Tandem reads the files of the Card's repo (`WF_RUNS_DIR` from its own environment only; never writes or deletes one; ignores what does not parse), keeps those whose chat `orca agent list` lists, and takes the newest `written`. No file for the repo: Orca is not asked. `agent list` is cached 15 s, one call at a time, asked again when a cached list misses the chat (D4); when Orca cannot be asked, a list up to 2 min old stands, and a miss on it says "could not reach Orca", not none.
- **Push**: `orca agent send orca_session_id:<id> "tandem push: <owner/repo>#<n> <feedback|start>\n<body>"`: the first line is the contract's subject, the body is unchanged. No `--now`: it queues behind a busy turn like the developer's own message. It needs no sender terminal, so it works from the launchd agent (PATH, TANDEM_PORT, HOME only), and it wakes an idle chat (proved on #66).
- **Not pushed**: no registration, or every registered chat gone: "no coordinator chat registered for <repo>" (was "no Orca Run found"; D3), the one reason that offers Start coordinator. A send Orca does not take: "Orca did not take the message: <Orca's error>", sent to no other chat (it coordinates other issues) and not retried (a timed-out send may have arrived). Focus's receipt keeps "Not pushed (<why>): it waits on GitHub for the coordinator".
- The #64 lookup (`orchestration run-list`, `worker-list`, `repo list`, chat checkouts) is gone. `orca terminal list` remains only for the checkout paths in Settings and Start coordinator.

Accepted: a coordinator in a terminal or in subagent mode registers nothing and gets no Push (the contract has no path to it); its answers wait for its next sweep, and the toast offers Start coordinator, which the developer can ignore while one runs.
