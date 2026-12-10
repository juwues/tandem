import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKFLOW } from "../core/config.ts";
import { NO_RUN, type BoardView, type Card } from "../core/types.ts";

// The store reads localStorage when it loads: stub the browser globals first, then import it.
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
let store: typeof import("./store.ts");
let triage: typeof import("./triage.ts");
beforeAll(async () => {
  store = await import("./store.ts");
  triage = await import("./triage.ts");
});
afterEach(() => vi.unstubAllGlobals());

const mk = (repo: string, number: number): Card =>
  ({ key: `${repo}#${number}`, repo, number, state: "open", labels: ["ready"], status: "Backlog", phase: "Backlog", inbox: false, nextStep: "build", onHold: false, waiting: null, fog: false, pullRequest: null }) as unknown as Card;
/** the Card as the page shows it: the server's Card under its optimistic patch */
const shown = (c: Card) => store.currentCards(store.useStore.getState()).find((x) => x.key === c.key)!;
const asHanded = (c: Card): Card => ({ ...c, status: "Todo", phase: "Todo" });
const hand = () => triage.TRIAGE_ENTRIES.find((e) => e.id === "hand")!;
const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Hand to agent: handed state", () => {
  const a = mk("o/with", 1);
  const b = mk("o/without", 2);
  beforeEach(() => {
    store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [a, b], repos: [], sync: {} } as unknown as BoardView, pending: {}, notice: null, marked: [], selected: a.key });
  });

  it("a delivered Push shows the Card staged in Todo; a second run sends it again (Start for one Card, #57)", async () => {
    vi.stubGlobal("fetch", reply({ push: { delivered: true, runId: "r", reason: null }, restoreError: null }));
    await triage.runTriage(hand(), [a]);
    expect(shown(a)).toMatchObject({ phase: "Todo", status: "Todo" });
    expect(store.useStore.getState().notice?.text).toBe("Handed to the coordinator · build");
    const fetched = vi.fn(reply({ push: { delivered: true } }));
    vi.stubGlobal("fetch", fetched);
    await triage.runTriage(hand(), [shown(a)]);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(shown(a).phase).toBe("Todo");
  });

  it("shows as handed while the write and the Push are on their way", async () => {
    let release!: () => void;
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (release = () => r(new Response(JSON.stringify({ push: { delivered: true } }), { headers: { "content-type": "application/json" } })))));
    const run = triage.runTriage(hand(), [a]);
    expect(shown(a).phase).toBe("Todo");
    release();
    await run;
  });

  it("a failed status write or Push rolls back with the reason, and can be retried", async () => {
    vi.stubGlobal("fetch", reply({ error: "GitHub GraphQL: boom" }, 500));
    await triage.runTriage(hand(), [a]);
    expect(shown(a)).toMatchObject({ phase: "Backlog", status: "Backlog" });
    expect(store.useStore.getState().notice).toMatchObject({ text: "Failed: GitHub GraphQL: boom", canStart: false, failed: true });
    vi.stubGlobal("fetch", reply({ push: { delivered: true } }));
    await triage.runTriage(hand(), [a]);
    expect(shown(a).phase).toBe("Todo");
  });

  it("an undelivered Push rolls back and offers Start coordinator", async () => {
    vi.stubGlobal("fetch", reply({ push: { delivered: false, runId: null, reason: NO_RUN }, restoreError: null }));
    await triage.runTriage(hand(), [b]);
    expect(shown(b).phase).toBe("Backlog");
    expect(store.useStore.getState().notice).toMatchObject({ text: "Not handed: no coordinator chat registered for without", canStart: true, start: [b] });
  });

  it("an undelivered Push whose status could not be put back says so", async () => {
    vi.stubGlobal("fetch", reply({ push: { delivered: false, runId: null, reason: NO_RUN }, restoreError: "o/without#2 keeps the status Todo: boom" }));
    await triage.runTriage(hand(), [b]);
    expect(store.useStore.getState().notice).toMatchObject({ text: "No coordinator chat registered for without; 1 failed: o/without#2 keeps the status Todo: boom", failed: true });
  });

  it("an unreachable Orca rolls back, names Orca and does not offer Start coordinator (#63)", async () => {
    const why = "could not reach Orca: orca terminal list timed out";
    vi.stubGlobal("fetch", reply({ push: { delivered: false, runId: null, reason: why } }));
    await triage.runTriage(hand(), [b]);
    expect(shown(b).phase).toBe("Backlog");
    expect(store.useStore.getState().notice).toMatchObject({ text: `Not handed over (${why})`, canStart: false, failed: true });
  });

  it("a bulk run with one handed, one without coordinator and one unreachable reads each right, and starts only the one without (#63)", async () => {
    const c = mk("o/down", 3);
    const why = "could not reach Orca: boom";
    store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [a, b, c], repos: [], sync: {} } as unknown as BoardView });
    vi.stubGlobal("fetch", async (url: string) =>
      reply({ push: url.includes("/o/with/") ? { delivered: true } : url.includes("/o/without/") ? { delivered: false, reason: NO_RUN } : { delivered: false, reason: why } })(),
    );
    await triage.runTriage(hand(), [a, b, c]);
    expect([a, b, c].map((x) => shown(x).phase)).toEqual(["Todo", "Backlog", "Backlog"]);
    expect(store.useStore.getState().notice).toMatchObject({
      text: `Handed 1 Card to the coordinator; no coordinator chat registered for without; 1 Card not handed over (${why})`,
      canStart: true,
      start: [b],
    });
  });

  it("a bulk run hands what reached a coordinator and names the rest in one notice", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.includes("/o/with/") ? reply({ push: { delivered: true } })() : reply({ push: { delivered: false } })()));
    await triage.runTriage(hand(), [a, b]);
    expect([a, b].map((x) => shown(x).phase)).toEqual(["Todo", "Backlog"]);
    expect(store.useStore.getState().notice?.text).toBe("Handed 1 Card to the coordinator; no coordinator chat registered for without");
  });
});

describe("a Next step or a hold on a staged Card (#57)", () => {
  const a = asHanded(mk("o/with", 1));
  const seed = () => store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [a], repos: [], sync: {} } as unknown as BoardView, pending: {}, notice: null, marked: [] });
  const entry = (id: string) => triage.TRIAGE_ENTRIES.find((e) => e.id === id)!;

  it("is no move: the labels only; a hold shows the Card in Backlog until it is released", async () => {
    seed();
    const fetched = vi.fn(reply({ ok: true }));
    vi.stubGlobal("fetch", fetched);
    await triage.runTriage(entry("hold"), [a]);
    expect(JSON.parse(String((fetched.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ add: ["on-hold"], remove: [] });
    expect(shown(a)).toMatchObject({ phase: "Backlog", status: "Todo", onHold: true });
    seed();
    await triage.runTriage(entry("next-specify"), [a]);
    expect(JSON.parse(String((fetched.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ add: ["needs-spec"], remove: ["ready"] });
    expect(shown(a).phase).toBe("Todo");
  });

  it("a hold whose write fails leaves the Card in Todo", async () => {
    seed();
    vi.stubGlobal("fetch", reply({ error: "boom" }, 500));
    await triage.runTriage(entry("hold"), [a]);
    expect(shown(a)).toMatchObject({ phase: "Todo", status: "Todo" });
  });
});

describe("moving Cards: Backlog, Todo and the Inbox group (#57)", () => {
  const inbox = (n: number, over: Partial<Card> = {}) => ({ ...mk("o/r", n), labels: ["inbox"], phase: "Backlog", inbox: true, status: null, nextStep: null, ...over }) as Card;
  const inboxOf = (c: Card) => store.currentCards(store.useStore.getState()).find((x) => x.key === c.key)!.inbox;
  const backlog = (n: number, over: Partial<Card> = {}) => ({ ...mk("o/r", n), labels: ["needs-spec"], nextStep: "specify", ...over }) as Card;
  const phaseOf = (c: Card) => store.currentCards(store.useStore.getState()).find((x) => x.key === c.key)!.phase;
  const seed = (cards: Card[], extra: Partial<ReturnType<typeof store.useStore.getState>> = {}) =>
    store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards, repos: [], sync: {} } as unknown as BoardView, pending: {}, notice: null, marked: [], moveStep: "keep", selected: null, ...extra });

  it("moves at once, writes the lane label per Card, clears the selection and offers Undo", async () => {
    const a = inbox(1);
    const b = inbox(2);
    seed([a, b], { marked: [a.key, b.key] });
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      return reply({ ok: true })();
    });
    const run = triage.runMove("Backlog");
    expect(inboxOf(a)).toBe(false); // optimistic, before the writes finish
    await run;
    expect(calls.map((c) => c.body)).toEqual([
      { add: ["needs-spec"], remove: ["inbox"] },
      { add: ["needs-spec"], remove: ["inbox"] },
    ]);
    const s = store.useStore.getState();
    expect(s.marked).toEqual([]);
    expect(s.notice).toMatchObject({ text: "Moved 2 Cards to Backlog (Specify)", failed: false });
    expect(s.notice?.undo).toBeTypeOf("function");
  });

  it("the Next step from the bar applies to every Card; a Card without a marked set moves the open Card", async () => {
    const a = inbox(1);
    seed([a], { selected: a.key, moveStep: "build" });
    vi.stubGlobal("fetch", reply({ ok: true }));
    await triage.runMove("Backlog");
    expect(store.useStore.getState().notice?.text).toBe("Moved r#1 to Backlog (Build)");
  });

  it("a failed write rolls only that Card back and says why", async () => {
    const a = inbox(1);
    const b = inbox(2);
    seed([a, b]);
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/o/r/1/labels") ? reply({ error: "boom" }, 500)() : reply({ ok: true })()));
    await triage.runMove("Backlog", [a, b]);
    expect(inboxOf(a)).toBe(true);
    expect(phaseOf(a)).toBe("Backlog");
    expect(store.useStore.getState().notice).toMatchObject({ text: "Moved 1 Card to Backlog (Specify), 1 failed: boom", failed: true });
  });

  it("Undo writes the inverse change and reports its own failure", async () => {
    const a = backlog(1);
    seed([a]);
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return reply({ ok: true })();
    });
    await triage.runMove("Inbox", [a]);
    expect(bodies).toEqual([{ add: ["inbox"], remove: ["needs-spec"] }]);
    store.useStore.getState().notice!.undo!();
    await vi.waitFor(() => expect(store.useStore.getState().notice?.text).toBe("Move undone"));
    expect(bodies[1]).toEqual({ add: ["needs-spec"], remove: ["inbox"] });
    vi.stubGlobal("fetch", reply({ error: "nope" }, 500));
    await triage.runMove("Inbox", [a]);
    expect(store.useStore.getState().notice?.undo).toBeUndefined(); // nothing moved, nothing to undo
  });

  it("a move to Todo stages at once (status Todo, nothing sent); a move back to Backlog unstages; Undo puts the status back", async () => {
    const a = inbox(1);
    const b = backlog(2);
    seed([a, b]);
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      return reply({ ok: true })();
    });
    const run = triage.runMove("Todo", [a, b]);
    expect([phaseOf(a), phaseOf(b)]).toEqual(["Todo", "Todo"]); // optimistic
    await run;
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      ["/api/cards/o/r/1/labels", { add: ["needs-spec"], remove: ["inbox"], status: "Todo" }],
      ["/api/cards/o/r/2/labels", { add: [], remove: [], status: "Todo" }],
    ]);
    expect(calls.some((c) => c.url.endsWith("/start"))).toBe(false);
    expect(store.useStore.getState().notice?.text).toBe("Staged 2 Cards in Todo");
    // the server's next snapshot shows b staged: moving it back writes Backlog
    seed([inbox(1), asHanded(backlog(2))]);
    calls.length = 0;
    await triage.runMove("Backlog", [shown(b)]);
    expect(calls.map((c) => c.body)).toEqual([{ add: [], remove: [], status: "Backlog" }]);
    expect(store.useStore.getState().notice?.text).toBe("Moved r#2 back to Backlog");
    store.useStore.getState().notice!.undo!();
    await vi.waitFor(() => expect(store.useStore.getState().notice?.text).toBe("Move undone"));
    expect(calls[1]!.body).toEqual({ add: [], remove: [], status: "Todo" });
  });

  it("a refused stage (a repo without statuses) rolls back with the reason", async () => {
    const b = backlog(2);
    seed([b]);
    vi.stubGlobal("fetch", reply({ error: "o/r has no issue status: use Hand to agent" }, 409));
    await triage.runMove("Todo", [b]);
    expect(phaseOf(b)).toBe("Backlog");
    expect(store.useStore.getState().notice).toMatchObject({ text: "Nothing moved, 1 failed: o/r has no issue status: use Hand to agent", failed: true });
  });

  it("moveBlocked names why a button is disabled", () => {
    const cfg = DEFAULT_WORKFLOW;
    expect(triage.moveBlocked("Backlog", [backlog(1)], cfg, "keep")).toBe("Already in Backlog");
    expect(triage.moveBlocked("Backlog", [backlog(1)], cfg, "build")).toBeNull();
    expect(triage.moveBlocked("Inbox", [backlog(1, { phase: "Build" })], cfg, "keep")).toBe("Not applicable: Build");
    expect(triage.moveBlocked("Todo", [backlog(1, { labels: ["needs-spec", "on-hold"], onHold: true })], cfg, "keep")).toBe("On hold: release it first");
  });
});

describe("toast copy names the outcome (#46)", () => {
  const entry = (id: string) => triage.TRIAGE_ENTRIES.find((e) => e.id === id)!;
  const c = mk("o/r", 7);
  const put = (card: Card) => store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [card], repos: [], sync: {} } as unknown as BoardView, pending: {}, notice: null, marked: [], selected: card.key });

  it("Hold says Held, and on a held Card Released", async () => {
    put(c);
    vi.stubGlobal("fetch", reply({}));
    await triage.runTriage(entry("hold"), [c]);
    expect(store.useStore.getState().notice?.text).toBe("Held · r#7");
    const held = { ...c, labels: [...c.labels, DEFAULT_WORKFLOW.holdLabel], onHold: true };
    put(held);
    await triage.runTriage(entry("hold"), [held]);
    expect(store.useStore.getState().notice?.text).toBe("Released · r#7");
  });

  it("the palette entry reads as one action per direction, not 'Hold' twice", () => {
    expect(entry("hold").label).toBe("Hold Card / Release hold");
  });
});

describe("buttons and palette read the Board's hold label (#41)", () => {
  const custom = { ...DEFAULT_WORKFLOW, holdLabel: "parked", holdLabels: ["parked"] };
  const parked = { ...mk("o/r", 9), labels: ["ready", "parked"], onHold: true };
  const defaultHeld = { ...mk("o/r", 10), labels: ["ready", "on-hold"] };
  it("blocks Hand to agent on the custom hold label, as the click would", () => {
    expect(triage.actionBlocked({ kind: "hand" }, [parked], custom)).toBe("Not applicable: on hold");
    expect(triage.applicable({ kind: "hand" }, [parked], custom)).toBe(false);
  });
  it("lets the default on-hold label pass when the Board names another", () => {
    expect(triage.actionBlocked({ kind: "hand" }, [defaultHeld], custom)).toBeNull();
    expect(triage.applicable({ kind: "hand" }, [defaultHeld], custom)).toBe(true);
  });
  it("without a Board reads the default's", () => {
    expect(triage.actionBlocked({ kind: "hand" }, [defaultHeld], undefined)).toBe("Not applicable: on hold");
  });
});

describe("Start N: every Card in Todo to the coordinator (#57)", () => {
  const a = asHanded(mk("o/with", 1));
  const b = asHanded(mk("o/without", 2));
  const c = mk("o/with", 3); // Backlog: not sent
  const seed = () =>
    store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [a, b, c], repos: [], sync: {} } as unknown as BoardView, pending: {}, notice: null, marked: [], starting: false, repoFilter: null });

  it("sends one Push per Todo Card and names them in one notice; no Run offers Start coordinator; the Cards stay in Todo", async () => {
    seed();
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (urls.push(url), reply({ push: url.includes("/o/with/") ? { delivered: true } : { delivered: false, reason: NO_RUN } })()));
    await triage.runStart();
    expect(urls.sort()).toEqual(["/api/cards/o/with/1/start", "/api/cards/o/without/2/start"]);
    expect(store.useStore.getState().notice).toMatchObject({ text: "Sent 1 Card to the coordinator (#1); 1 Card not sent: no coordinator chat registered for without", canStart: true, start: [b] });
    expect([shown(a).phase, shown(b).phase]).toEqual(["Todo", "Todo"]);
    expect(store.useStore.getState().starting).toBe(false);
  });

  it("a double click sends once: a Start that runs takes no second one", async () => {
    seed();
    let release!: () => void;
    const fetched = vi.fn(() => new Promise<Response>((r) => (release = () => r(new Response(JSON.stringify({ push: { delivered: true } }), { headers: { "content-type": "application/json" } })))));
    vi.stubGlobal("fetch", fetched);
    const first = triage.runStart([a]);
    expect(store.useStore.getState().starting).toBe(true);
    await triage.runStart([a]);
    expect(fetched).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(store.useStore.getState().starting).toBe(false);
  });

  it("a failed request is named and leaves the Cards staged", async () => {
    seed();
    vi.stubGlobal("fetch", reply({ error: "boom" }, 500));
    await triage.runStart([a]);
    expect(store.useStore.getState().notice).toMatchObject({ text: "1 failed: with#1: boom", failed: true });
    expect(shown(a).phase).toBe("Todo");
  });

  it("todoCards: the open Cards in Todo", () => {
    expect(triage.todoCards([a, b, c, { ...a, key: "x", state: "closed" } as Card]).map((x) => x.number)).toEqual([1, 2]);
  });
});
