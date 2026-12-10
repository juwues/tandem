# Tandem

A personal kanban board over GitHub issues where one developer steers agentic coding and gives human-in-the-loop feedback without leaving the board.

## Language

**Tandem**:
The product: one developer and their coding agents working the same GitHub issues, with the board as the human's seat.
_Avoid_: the tracker, the dashboard

**Tandem Next**:
The sprint test build: a second Tandem built from the integration branch `next` by `npm run next`, running beside the real Tandem on port 4318 with its own home, on real GitHub. It names itself "Tandem Next · Build N" and sends no notifications (#52).
_Avoid_: staging, beta, preview (a preview is the static demo deploy)

**Board**:
The kanban view of issues across the developer's repos, with one column per Phase.
_Avoid_: project, kanban

**Lane**:
One repo's part of the Board when "Group by repo" is on: a collapsible head (repo, Card count) over that repo's columns, all under one shared row of Phase heads. Only a grouping of the Board by repo, never a Phase or a Next step.
_Avoid_: swimlane, group (Done days are groups)

**Phase**:
The rough stage of development a Card is in, which is its Board column, bound to GitHub's issue status (#57): Backlog, Todo, UX Design, Build, Done.
_Avoid_: column, status, lane

**Inbox**:
The untriaged Cards: a group at the top of the Backlog column ("Inbox N", collapsible), not a Phase. A Card is there while it carries the `inbox` label or has no Next step (no lane label, or needs direction).
_Avoid_: triage column

**Staged**:
A Card in Todo: the developer put it there (a move to Todo, or Hand to agent) for agents and other humans to pick up. On GitHub it is the issue status Todo (ADR 0006); nothing is sent until Start. It stays in Todo until an agent sets In progress.
_Avoid_: handed, queued, assigned

**Start**:
"Start N" on the Todo head (palette "Start Todo Cards"): a Push of every Card in Todo to the running coordinator, also of one sent before. "Hand to agent" (`a`) is stage and Start for one Card.
_Avoid_: launch, run

**Next step**:
The stage an agent or the developer takes next on a Card (design, specify, build), independent of its Phase. Spec, implementation and technical review are all activities inside the Build Phase.
_Avoid_: lane (in Tandem's UI), state

**Card**:
One GitHub issue as it appears on the Board.
_Avoid_: ticket, task

**Selection**:
The Cards the developer has marked on the Board to move or triage together (cmd/ctrl-click, shift-click, `x`). It spans columns, is never saved, and ends when the Cards move or the developer clears it.
_Avoid_: bulk, batch, marked set

**Wayfinder issue**:
An issue of the `/wayfinder` skill: a map (`wayfinder:map`) or one of its decision tickets (`wayfinder:<kind>`). Never a Card and never on the Board; Tandem does not show them (the Wayfinder maps view was removed, #15).
_Avoid_: epic, roadmap

**Feedback**:
Any human answer an agent waits on or reacts to: answering a decision request, reacting to a design round, approving or holding a merge, and (not blocking) accepting or challenging an agent decision.
_Avoid_: review, comment

**Waiting on me**:
The set of Cards blocked on the developer's Feedback (decision request, design round, PR approval), ordered by closeness to Done first, then by age. An agent decision never puts a Card here: the agent does not wait on it.
_Avoid_: notifications, queue

**Focus**:
Waiting on me, one Card at a time: the list steps aside and each ask is shown alone, the blockers first, then the unseen Looks. In Focus an option sends when it is clicked or its digit is pressed, and shows beforehand the comment it will write (a design round with further axes takes one pick per axis and sends on the pick that completes them); an answer with a note is sent from the note. A decision with several questions takes one pick per question and is sent with `⌘↵`. Giving Feedback or marking Seen moves on to the next Card; passing a Look does not mark it Seen. Started from the list (key `f`), left with `esc`.
_Avoid_: review mode, slideshow, wizard

**Agent decision**:
A choice an agent made on its own and recorded on the issue ("Agent decision (D<k>): not blocking"). The Card carries `agent-decided` until the developer accepts. States: new, accepted, challenged. It never blocks, so it is not Waiting on me.
_Avoid_: blocker, approval

**Look**:
The developer checking the finished result of a Card with UX impact after it reaches Done, at a prepared preview URL.
_Avoid_: QA, acceptance, review

**Seen**:
A Done Card whose Look the developer has taken. Seen Cards leave the Board after a while; unseen ones stay. Opening a Card in To look at marks it Seen; so do the row's Mark Seen button and Mark Seen on the Selection bar (key `e`).
_Avoid_: read, acknowledged

**Push**:
Tandem telling an agent that feedback has arrived, so that work resumes without the developer starting or pinging the agent themselves.
_Avoid_: trigger, dispatch, run

**Coordinator chat**:
The Orca chat a coordinator runs in and has registered for its repo: where a Push is sent, as a message like the developer's own. Tandem looks one up only when it sends a Push; "no coordinator chat registered" is a fact about that Push, never a statement about whether a coordinator is running (a coordinator in a terminal registers none, #14).
_Avoid_: Orca Run (the coordinator's orchestration run; a Push no longer goes to it), coordinator state, session

**On hold**:
A Card the developer parked with the hold label (Hold Card in the Card's More menu, key `h`; Release hold takes it back). No stage starts on it and its pull request is not merged, as agent-workflow reads the label `on-hold` (its `docs/contract.md`, "Labels"); Hand to agent is not offered for it. Not the same as **Hold merge**, the verdict on a PR approval that keeps the PR open. The toast says "Held" or "Released".
_Avoid_: pause, freeze, a bare "Hold" on a control (it names both)

**Merge held**:
The chip of a Card whose pull request merge is held by one of the workflow's merge labels (`on-hold-after-spec`, `do-not-merge`; **Hold merge** on a PR approval adds `do-not-merge`). Only the merge waits: stages still start, unlike **On hold**, and a Card On hold shows only On hold (#41).
_Avoid_: On hold, a bare "Held"

**Needs direction**:
The fog mark of a Card (label `needs-direction`, key `w` or the More menu; the same key clears it): its destination is unclear, so it has no Next step until the developer sets the direction their own way and clears the mark (an agent may set the mark, never the direction). Tandem names no tool for it (#40).
_Avoid_: fog (in UI copy), wayfinder, blocked

**Agent activity**:
Which Cards in UX Design and Build an agent is working on, read from the coordination log: Working, Stuck (no movement for a while), Parked (waits on the developer), Queued (Feedback given, run not resumed), On hold.
_Avoid_: progress, status, jobs
