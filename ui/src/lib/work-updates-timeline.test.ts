import { describe, expect, it } from "vitest";
import type { Issue } from "@paperclipai/shared";
import { buildWorkUpdatesView } from "./work-updates";
import { TIMELINE, buildTimelineGeometry, formatTimelineSpan, relativeDayLabel } from "./work-updates-timeline";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-12-01T00:00:00.000Z").getTime();
const at = (days: number) => new Date(T0 + days * DAY);

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    identifier: `LCH-${id}`,
    parentId: null,
    title: `Task ${id}`,
    status: "todo",
    assigneeAgentId: null,
    assigneeUserId: null,
    isUnreadForMe: false,
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  } as Issue;
}

const names: Record<string, string> = { cto: "CTO", be: "Backend Engineer", db: "Dashboard Builder" };
const assigneeName = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) =>
  issue.assigneeAgentId ? names[issue.assigneeAgentId] ?? null : null;

/** The design's LCH-644: two failed attempts (BE, then a DB retry), then two finished BE runs. */
function lch644() {
  const root = makeIssue("644", { status: "in_progress", assigneeAgentId: "cto" });
  const runs = [
    makeIssue("647", { parentId: "644", status: "blocked", assigneeAgentId: "be", createdAt: at(1) }),
    makeIssue("646", { parentId: "644", status: "blocked", assigneeAgentId: "db", createdAt: at(2) }),
    makeIssue("645", { parentId: "644", status: "done", assigneeAgentId: "be", createdAt: at(8) }),
    makeIssue("803", { parentId: "644", status: "done", assigneeAgentId: "be", createdAt: at(12) }),
  ];
  const issueById = new Map([root, ...runs].map((issue) => [issue.id, issue]));
  return buildWorkUpdatesView(runs.map((issue) => ({ kind: "issue" as const, timestamp: 0, issue })), {
    issueById,
    liveIssueIds: new Set(),
    currentUserId: null,
  }).workflows[0]!;
}

const outputs = new Map([
  ["645", [{ issueId: "645", title: "login.csv" }]],
  ["803", [{ issueId: "803", title: "activity.csv" }, { issueId: "803", title: "notes.md" }]],
]);

describe("buildTimelineGeometry", () => {
  it("stacks lanes: lead, one per agent in hand-out order, then outputs", () => {
    const geometry = buildTimelineGeometry(lch644(), { assigneeName, outputsByIssueId: outputs, now: at(15).getTime() });
    expect(geometry.lanes.map((lane) => [lane.kind, lane.name])).toEqual([
      ["lead", "CTO"],
      ["agent", "Backend Engineer"],
      ["agent", "Dashboard Builder"],
      ["outputs", "Outputs"],
    ]);
    expect(geometry.lanes.map((lane) => lane.top)).toEqual([0, 136, 272, 408]);
  });

  it("places runs left to right, retries closer to the run they retry, in their agent's lane", () => {
    const geometry = buildTimelineGeometry(lch644(), { assigneeName, now: at(15).getTime() });
    expect(geometry.runs.map((entry) => [entry.run.issue.id, entry.laneIndex, entry.x, entry.retryOfPrevious])).toEqual([
      ["647", 1, TIMELINE.trackStart, false],
      ["646", 2, TIMELINE.trackStart + TIMELINE.retryStep, true],
      ["645", 1, TIMELINE.trackStart + TIMELINE.retryStep + TIMELINE.retryStep, true],
      ["803", 1, TIMELINE.trackStart + 2 * TIMELINE.retryStep + TIMELINE.step, false],
    ]);
  });

  it("folds retries into the lead's handoff card and draws retry links", () => {
    const geometry = buildTimelineGeometry(lch644(), { assigneeName, now: at(15).getTime() });
    expect(geometry.handoffs.map((card) => card.runs.map((run) => run.issue.id))).toEqual([
      ["647", "646", "645"],
      ["803"],
    ]);
    // Every run's down-arrow lands inside its handoff card.
    for (const card of geometry.handoffs) {
      for (const run of card.runs) {
        const entry = geometry.runs.find((item) => item.run === run)!;
        expect(entry.arrowX).toBeGreaterThanOrEqual(card.x);
        expect(entry.arrowX).toBeLessThanOrEqual(card.x + card.width);
      }
    }
    expect(geometry.retries.map((link) => [link.from.run.issue.id, link.to.run.issue.id])).toEqual([
      ["647", "646"],
      ["646", "645"],
    ]);
  });

  it("puts one output card under each producing run and counts every output", () => {
    const geometry = buildTimelineGeometry(lch644(), { assigneeName, outputsByIssueId: outputs, now: at(15).getTime() });
    expect(geometry.outputs.map((entry) => [entry.run.run.issue.id, entry.output.title, entry.extra])).toEqual([
      ["645", "login.csv", 0],
      ["803", "activity.csv", 1],
    ]);
    expect(geometry.outputs.every((entry) => entry.y === 408 + TIMELINE.cardTop)).toBe(true);
    expect(geometry.stats).toMatchObject({ handoffs: 4, failedRuns: 2, agents: 2, outputs: 3 });
    expect(geometry.stats.recoveredBy?.id).toBe("645");
  });

  it("labels the axis like the design and ends on Today while open", () => {
    const geometry = buildTimelineGeometry(lch644(), { assigneeName, now: at(15).getTime() });
    expect(geometry.ticks.map((tick) => tick.label)).toEqual(["2w ago", "1w ago", "3d ago", "Today"]);
    expect(geometry.final.open).toBe(true);
    expect(geometry.width).toBeGreaterThan(geometry.final.x + TIMELINE.finalWidth);
  });

  it("maps a lone task without a lead lane", () => {
    const lone = makeIssue("lone", { status: "done", assigneeAgentId: "be" });
    const geometry = buildTimelineGeometry({ root: lone, runs: [], status: "done" }, { assigneeName, now: at(1).getTime() });
    expect(geometry.lanes.map((lane) => lane.kind)).toEqual(["agent", "outputs"]);
    expect(geometry.handoffs).toHaveLength(0);
    expect(geometry.runs).toHaveLength(1);
  });
});

describe("labels", () => {
  it("formats relative days and spans", () => {
    const now = at(30).getTime();
    expect(relativeDayLabel(at(30).getTime(), now)).toBe("Today");
    expect(relativeDayLabel(at(27).getTime(), now)).toBe("3d ago");
    expect(relativeDayLabel(at(16).getTime(), now)).toBe("2w ago");
    expect(formatTimelineSpan(30 * 60 * 1000)).toBe("~30 min");
    expect(formatTimelineSpan(3 * DAY)).toBe("~3 days");
    expect(formatTimelineSpan(15 * DAY)).toBe("~2 weeks");
  });
});
