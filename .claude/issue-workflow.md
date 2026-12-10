# issue-workflow profile: tandem

<!-- profile-template: 2 -->

<!-- Read by the agent-workflow skills (https://github.com/juwues/agent-workflow). Project facts only; commands and
     invariants live in CLAUDE.md. -->

## Labels

- lanes: `needs-design` → `needs-spec` → `ready`; the phase is GitHub's issue status, no `phase:*` labels (`WF_PHASE_LABELS=off`, #43; agent-workflow `docs/contract.md`, "Phases and statuses")
- hold: `on-hold` (Tandem's Hold Card) always stops every stage start and the merge; `on-hold-after-spec` = stop after Specify; `do-not-merge`
- context labels triage may add: `enhancement`, `bug`, `polish`, `accessibility`, `ux-impact`
- `inbox` and `wayfinder:*` issues are never in a lane

## Sources

- product: `docs/brief.md` (user jobs 1-13, Board model, Push, hard requirements), `GLOSSARY.md` (use its terms in code, UI copy and issues)
- architecture: `docs/adr/` (0001 local web app, 0002 GitHub sync, 0003 Push via Orca, 0004 config and local state, 0006 native issue status)
- design system: `DESIGN.md` (direction, tokens, named rules; written by `/impeccable document`), implemented as tokens in `src/web/styles.css` (`:root` with `light-dark()`; dark follows `prefers-color-scheme` unless `[data-theme]`). Update DESIGN.md when a token or named rule changes
- the contract Tandem reads and writes: agent-workflow `docs/contract.md` (board client contract v2; written by `bin/decide.sh`); Tandem's side is `src/core/contract.ts` (`CONTRACT_VERSION`), pinned by the golden fixtures in `src/core/contract-fixtures/`

## Jobs

- list: `docs/brief.md` "User jobs" (numbered 1-13)

## Design quality

Impeccable plugin (`/impeccable <verb>`). Mode: Operate (a dense tool for one expert user, "look and feel like Linear": keyboard-first, calm, dense).
- brief: `/impeccable shape <goal>`; as a worker, asserted from the issue, `docs/brief.md` and this profile
- current-state review: `/impeccable critique <target>`, `/impeccable audit <target>`
- variant lenses: `distill`, `clarify`, `onboard` (empty and first-run states) as thinking lenses
- build: `/impeccable <outcome and target>` with the spec's ACs
- gate (UI PRs): `/impeccable audit` on the touched surface, one bounded pass unattended; fix P0/P1, list P2/P3 in the PR
- polish / detector: `/impeccable polish <target>`; detector hook stays on. The rendered detector on a URL does not run on Tandem (no Chrome; the `/api/events` stream keeps navigation busy until timeout): use the source scan and Playwright reads

## Default acceptance criteria (UI)

- [ ] Empty, loading and error states handled
- [ ] Fully usable by keyboard (shortcut listed in the command palette); focus visible
- [ ] Light and dark theme both checked (screenshots of both)
- [ ] Optimistic: the UI reflects the action at once; a failure rolls back with a message
- [ ] Only tokens from `src/web/styles.css`, no raw hex in components
- [ ] GLOSSARY.md terms in UI copy (Card, Phase, Next step, Feedback, Push, Look, Seen, Waiting on me)

## Components

Own components in `src/web/components/`; `cmdk` for the command palette (https://github.com/pacocoursey/cmdk). Dialog, Toast, Tooltip (later Menu/Popover) come from Base UI (`@base-ui/react`) behind thin wrappers in `src/web/ui/`; components import the wrappers, never the library. Tokens from `src/web/styles.css` stay the only styling (Base UI ships no CSS). `docs/adr/0005-ui-component-library.md`.

## Screenshots

- tool: a Node script with the repo's `@playwright/test` chromium (no Google Chrome installed; the Playwright MCP needs Chrome). Script and PNGs in the scratchpad, never in the worktree
- widths: 1440 and 1024 (desktop only, brief); themes: light and dark (`colorScheme` option)
- entry URL: `http://localhost:<port>/board` is the Board (`/` opens Waiting on me, so a script that waits for Board columns times out there), on demo data (see "Prototype: host"); demo Cards cover every waiting kind (`src/core/fixtures.ts`)
- scripted drag: take a Card in the first screen or `scrollIntoView` it first; the `boundingBox` of an off-screen Card points outside the viewport and the drop does nothing (`pickUp` in `e2e/drag.spec.ts`)

## Prototype

- host: `TANDEM_SOURCE=fixture TANDEM_PORT=<port> TANDEM_WEB_PORT=<port+100> npm run dev`, then `http://localhost:<port+100>/?variant=<key>` (HMR); demo data, fake Push
- switcher: `src/web/prototype/Switcher.tsx`, created on the first proto branch (fixed bottom pill, ← key →, updates `?variant=`); not on main
- branch: `proto/<n>-<slug>`, own worktree, never merged
- share: hosted preview `https://juwues.github.io/tandem/proto-<n>/` (`proto-serve.sh hosted`, the config's `wf_proto_preview_url`: every Design round publishes the worktree's static demo to the public gh-pages, demo data only, runs in the page; the sweep removes it when the issue closes), plus the local URL and start command as fallback. A PR preview only when asked: `scripts/deploy-preview.sh pr-<n>` (`--remove <name>` takes one down)
- data: fixtures only (`src/core/fixtures.ts`); extend them on the proto branch when a variant needs more states; numbers stay unique (unit-tested). Fixture moves live in the dev server's memory: `curl -X POST localhost:<port>/api/fixture/reset` (or a restart) before each screenshot. Vite and tsx watch miss edits in an Orca worktree: restart the dev server before each screenshot pass and check `/api/board` shows the new fixture first
- look (Build's Look comment): `Preview:` is the local start command plus URL; `Path:` the route and query

## Canvas

none

## Risk areas

- `src/core/contract.ts` and `src/core/card.ts`: what Tandem reads from and writes to GitHub as the user (a wrong marker or comment shape breaks the agents)
- `src/server/github.ts`, `src/server/board.ts`: sync, rate limits, cache
- `src/server/push.ts`: Orca CLI calls. Unit tests with a fake runner do not prove a send: before READY run the exact argv once for real from `env -i HOME=$HOME PATH=$PATH` (the launchd agent's env, no ORCA_*) to a chat the user approved, and put the result in the PR body
- `src/core/config.ts`: Phase mapping defaults

## Branches

- name: `<type>/<n>-<kebab-slug>`, type `fix|feat|test|docs|chore`
- worktree notes: `npm ci` in a new worktree, no symlinked node_modules (`wf_install`: prep and `wt.sh init` run it once per worktree). In an EnterWorktree session the shell refuses compound commands (heredocs, inline scripts, pipes or loops around `git`/`gh`): one plain command per call, scripts and long bodies as files in the scratchpad. Git in another repo (e.g. an agent-workflow skill edit) is refused too: name it a user step in the report. No formatter is configured (long lines are kept by hand): never run `prettier`, it reflows whole files

## Verification

- gate command: `npm run verify` (typecheck, vitest, build, Playwright E2E on the built app with demo data)
- E2E port: `E2E_PORT=<port> npm run e2e`; output outside the worktree: `E2E_OUT=<scratchpad>/e2e`
- a red gate's evidence: `wf_verify` writes the E2E output to `<git common dir>/agent-ledgers/e2e-out/<branch, / as ~>` (`error-context.md` per failed test; the last red run moves to `<dir>~prev` when the next starts); read it before rerunning a load-only flake (#50)
- fast checks: `npm run check:selectors`, `npm run check:e2e-reset`, `npm run typecheck` (seconds; the first steps of `verify`)
- repeat-run command: `E2E_PORT=<port> npx playwright test <spec> -g "<test>" --repeat-each=<n> --retries=0 --workers=1` (10 runs for a new timing test, 30 for a flake proof; when `-g` stays green, repeat the whole spec file: a race with the test before it shows only there)
- unit tests next to the code (`*.test.ts`); E2E in `e2e/`
- E2E shares one fixture server, reset before every test (`e2e/fixtures.ts` auto-fixture → `POST /api/fixture/reset`, fixture mode only): specs import `test`/`expect` from `./fixtures.ts` (`npm run check:e2e-reset`), start from boot-state demo data and may change any Card; new demo Cards go in `src/core/fixtures.ts` (numbers are unit-tested unique); `--repeat-each` is safe on any test with `--workers=1` only (several workers reset the one server under each other: every test that writes fails at random)
- E2E intercepts (`page.route`) go in before `page.goto`: one registered a few ms before the key or click that sends is not always in force yet, and the write reaches the server
- after a sheet or pane redesign the first full E2E run is mostly 12 s timeouts (20 min): run `--timeout=5000` per file first to list the breakage, fix by file, then the full gate
- a screenshot of a popover or dialog waits ~300 ms after opening (the 120 ms fade shows half transparent)
- anything that changes what Tandem writes to GitHub: a unit test asserting the exact comment text and that `parseMarker` returns null for it

## Pull requests

- screenshots: attached to the PR body via `gh pr comment --attach` or uploaded to the issue; never committed
- required in body: `Closes #<n>`, ACs as a checklist with evidence, `/impeccable audit` result for UI PRs

## Decisions

- one-way (ask the user): a Design round; reversing a recorded UX decision; changing what Tandem writes to GitHub (comment shapes, labels, issue statuses) beyond the agent-workflow contract; anything that writes to repos other than through the developer's explicit action
- explicitly two-way: internal structure, client state shape, API routes, test layout
- digest cap: 2h

## Sprint

User decision 2026-12-02: `WF_SPRINT=on`; Tandem Next runs on real GitHub. Loop: `~/.claude/agent-workflow/reference/sprint.md`.
- integration branch: `next`, never deployed; created from `main` at each sprint start
- light checks: `npm run check:selectors`, `npm run check:e2e-reset`, `npm run typecheck`, `npm run test`, `npm run build`, one smoke E2E (`E2E_PORT=<port> npm run e2e -- e2e/launch.spec.ts e2e/board.spec.ts`) plus the specs the change touches; tandem has no hooks or CI, so the sprint worker runs them and lists them in the PR
- deferred: the full `npm run verify` (whole E2E suite), screenshots desktop + mobile, the design gate ("Design quality"), the review
- test build: **Tandem Next**, `npm run next` (CLAUDE.md "Commands"): builds `origin/next` in a cache of its own and runs it as the launchd agent `dev.tandem.next` on 4318 with its own `TANDEM_HOME`, on real GitHub (writes as the user)
- hardening checklist, beyond full Verification:
  - a change to what Tandem writes to GitHub (`src/core/contract.ts`, `card.ts`): the exact-text unit test and `parseMarker` returning null for it ("Verification"); the contract fixtures match the agent-workflow revision in `PIN.json`
  - a change to `~/.tandem/state.json`: the real instance still reads an old file (backward-compatible read, unit test); Tandem Next's `TANDEM_HOME` is disposable
  - a sprint bug that wrote to a real issue: named in the hardening PR with the issue link

## Orchestration

- runner: Orca; max workers from the global settings
- executable facts: `.claude/issue-workflow.sh`
- merge gate: `npm run verify` in `merge-pr.sh prep`; no CI
- parallel leads: the note names the shared web files (`CardPane.tsx`, `triage.ts`, `store.ts`), not only core files; or the smaller PR goes first
- copy: no Copy section (no copy pass); UI copy follows `GLOSSARY.md`
- drafts: a new question panel's draft id goes into `liveDraftIds` (`core/drafts.ts`), or the next snapshot prunes it

## Retro

- running log: `.claude/retro-log.md`
- context files: `~/.claude/CLAUDE.md`, `CLAUDE.md`, this profile, the agent-workflow skills
- metric sources: the gate log `WF_CHECKS_TSV` (`.claude/issue-workflow.sh`) and the run's friction ledgers
- edits land: project facts here or in CLAUDE.md, committed on the PR branch or directly on main for docs-only changes
