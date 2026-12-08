import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKFLOW } from "../core/config.ts";
import type { BoardView, Card } from "../core/types.ts";

const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
let store: typeof import("./store.ts");
let drag: typeof import("./drag.ts");
let triage: typeof import("./triage.ts");
beforeAll(async () => {
  store = await import("./store.ts");
  drag = await import("./drag.ts");
  triage = await import("./triage.ts");
});
afterEach(() => vi.unstubAllGlobals());

const mk = (n: number, over: Partial<Card>): Card =>
  ({ key: `o/r#${n}`, repo: "o/r", number: n, state: "open", labels: [], phase: "Backlog", inbox: true, status: null, nextStep: null, onHold: false, waiting: null, fog: false, pullRequest: null, ...over }) as unknown as Card;
const inbox = mk(1, { labels: ["inbox"] });
const backlog = mk(2, { phase: "Backlog", inbox: false, labels: ["needs-spec"], nextStep: "specify" });
const build = mk(3, { phase: "Build", inbox: false, labels: ["in-build"], nextStep: "build" });
const closed = mk(4, { phase: "Done", inbox: false, state: "closed" });
const todo = mk(5, { phase: "Todo", inbox: false, labels: ["ready"], status: "Todo", nextStep: "build" });
const held = mk(6, { phase: "Backlog", inbox: false, labels: ["ready", "on-hold"], nextStep: "build", onHold: true });

describe("drop targets follow the dragged set", () => {
  beforeEach(() => {
    store.useStore.setState({ board: { workflow: DEFAULT_WORKFLOW, cards: [inbox, backlog, build, closed, todo, held], repos: [], sync: {} } as unknown as BoardView, moveStep: "keep" });
  });

  it("agent-owned Phases refuse with their reason, whatever is dragged", () => {
    for (const to of ["Build", "UX Design"] as const) expect(drag.dropBlocked(to, [inbox])).toBe("Agents move Cards here: stage in Todo, then Start");
    expect(drag.dropBlocked("Done", [backlog])).toBe("Done follows the merged PR");
  });

  it("a Card that cannot move (Build, Done) has no valid column; the reason is moveBlocked's", () => {
    for (const to of ["Backlog", "Todo"] as const) {
      expect(drag.dropBlocked(to, [build])).toBe("Not applicable: Build");
      expect(drag.dropBlocked(to, [build])).toBe(triage.moveBlocked(to, [build], DEFAULT_WORKFLOW, "keep"));
    }
    expect(drag.dropBlocked("Backlog", [closed])).toBe("Not applicable: Done");
  });

  it("Backlog triages an Inbox Card and unstages a Todo Card; Todo stages both; a Card on its own column is no target (#57)", () => {
    expect(drag.dropBlocked("Backlog", [inbox])).toBeNull();
    expect(drag.dropBlocked("Todo", [inbox])).toBeNull();
    expect(drag.dropBlocked("Backlog", [backlog])).toBe("Already in Backlog");
    expect(drag.dropBlocked("Todo", [backlog])).toBeNull();
    expect(drag.dropBlocked("Todo", [todo])).toBe("Already in Todo");
    expect(drag.dropBlocked("Backlog", [todo])).toBeNull();
  });

  it("a Card on hold or needing direction cannot be staged: the reason says what to do", () => {
    expect(drag.dropBlocked("Todo", [held])).toBe("On hold: release it first");
    expect(drag.dropBlocked("Todo", [mk(7, { labels: ["needs-direction"], fog: true })])).toBe("Needs direction: set the direction first");
    expect(drag.dropBlocked("Backlog", [held])).toBe("Already in Backlog");
  });

  it("a mixed set is a target as soon as one Card moves", () => {
    expect(drag.dropBlocked("Backlog", [inbox, backlog, build])).toBeNull();
    expect(drag.dropBlocked("Todo", [held, backlog])).toBeNull();
    expect(drag.dropBlocked("Todo", [todo, build])).toBe("Not applicable: Build"); // nothing moves: moveBlocked words it
  });

  it("the Next step from the bar can make a Backlog Card movable again", () => {
    store.useStore.setState({ moveStep: "build" });
    expect(drag.dropBlocked("Backlog", [backlog])).toBeNull();
  });
});
