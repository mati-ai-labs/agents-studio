import { describe, expect, it } from "vitest";
import type { Issue } from "@paperclipai/shared";
import { buildWorkUpdatesView } from "./work-updates";
import { buildTimelineLayout, formatTimelineSpan } from "./work-updates-timeline";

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
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    isUnreadForMe: false,
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  } as Issue;
}

const names: Record<string, string> = { cto: "CTO", be: "Backend Engineer", db: "Dashboard Builder" };
const assigneeName = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) =>
  issue.assigneeAgentId ? names[issue.assigneeAgentId] ?? null : null;

function workflowFixture() {
  const root = makeIssue("644", { status: "in_progress", assigneeAgentId: "cto", createdAt: at(0) });
  const first = makeIssue("647", {
    parentId: "644", status: "blocked", assigneeAgentId: "be", createdAt: at(1), updatedAt: at(2),
  });
  const retry = makeIssue("646", {
    parentId: "644", status: "blocked", assigneeAgentId: "db", createdAt: at(2), updatedAt: at(3),
  });
  const done = makeIssue("645", {
    parentId: "644", status: "done", assigneeAgentId: "be", createdAt: at(4), completedAt: at(6),
  });
  const issueById = new Map([root, first, retry, done].map((issue) => [issue.id, issue]));
  const view = buildWorkUpdatesView(
    [first, retry, done].map((issue) => ({ kind: "issue" as const, timestamp: 0, issue })),
    { issueById, liveIssueIds: new Set(), currentUserId: null },
  );
  return view.workflows[0]!;
}

describe("buildTimelineLayout", () => {
  it("puts each agent in its own lane and places runs on the time axis", () => {
    const layout = buildTimelineLayout(workflowFixture(), { assigneeName, now: at(10).getTime() });

    expect(layout.ownerName).toBe("CTO");
    expect(layout.lanes.map((lane) => [lane.name, lane.blocks.map((block) => block.run.issue.id)])).toEqual([
      ["Backend Engineer", ["647", "645"]],
      ["Dashboard Builder", ["646"]],
    ]);
    // The axis starts when the parent task was created and runs to "now" while it's open.
    expect(layout.start).toBe(at(0).getTime());
    const done = layout.lanes[0]!.blocks[1]!;
    expect(done.left).toBeCloseTo(40);
    expect(done.width).toBeCloseTo(20);
    expect(done.open).toBe(false);
  });

  it("marks the lead's handoffs and flags retries", () => {
    const layout = buildTimelineLayout(workflowFixture(), { assigneeName, now: at(10).getTime() });
    expect(layout.handoffs.map((handoff) => [handoff.run.issue.id, handoff.retry])).toEqual([
      ["647", false],
      ["646", true],
      ["645", true],
    ]);
  });

  it("summarises span, failures, recovery, agents and outputs", () => {
    const layout = buildTimelineLayout(workflowFixture(), {
      assigneeName,
      now: at(10).getTime(),
      outputs: [
        { key: "a", title: "report.md", href: "/a", kind: "document", issueId: "645", createdAt: at(6) },
      ],
    });
    expect(layout.stats).toMatchObject({
      handoffs: 3,
      failedRuns: 2,
      agents: 2,
      outputs: 1,
    });
    expect(layout.stats.recoveredBy?.id).toBe("645");
    expect(layout.stats.spanMs).toBe(5 * DAY);
    expect(layout.outputs[0]!.left).toBeCloseTo(60);
  });

  it("stacks overlapping runs of the same agent into separate rows", () => {
    const root = makeIssue("r", { status: "in_progress", assigneeAgentId: "cto" });
    const a = makeIssue("a", { parentId: "r", status: "in_progress", assigneeAgentId: "be", createdAt: at(1) });
    const b = makeIssue("b", { parentId: "r", status: "in_progress", assigneeAgentId: "be", createdAt: at(2) });
    const issueById = new Map([root, a, b].map((issue) => [issue.id, issue]));
    const workflow = buildWorkUpdatesView(
      [a, b].map((issue) => ({ kind: "issue" as const, timestamp: 0, issue })),
      { issueById, liveIssueIds: new Set(), currentUserId: null },
    ).workflows[0]!;

    const layout = buildTimelineLayout(workflow, { assigneeName, now: at(5).getTime() });
    expect(layout.lanes[0]!.rowCount).toBe(2);
    expect(layout.lanes[0]!.blocks.map((block) => block.row)).toEqual([0, 1]);
    expect(layout.lanes[0]!.blocks.every((block) => block.open)).toBe(true);
  });

  it("gives a lone task a single block and no handoffs", () => {
    const lone = makeIssue("lone", { status: "done", assigneeAgentId: "be", createdAt: at(0), completedAt: at(0.01) });
    const layout = buildTimelineLayout({ root: lone, runs: [], status: "done" }, { assigneeName, now: at(1).getTime() });
    expect(layout.handoffs).toHaveLength(0);
    expect(layout.lanes).toHaveLength(1);
    expect(layout.lanes[0]!.blocks[0]!.width).toBeGreaterThanOrEqual(6);
  });
});

describe("formatTimelineSpan", () => {
  it("picks a readable unit", () => {
    expect(formatTimelineSpan(30 * 60 * 1000)).toBe("~30 min");
    expect(formatTimelineSpan(5 * 60 * 60 * 1000)).toBe("~5 hours");
    expect(formatTimelineSpan(3 * DAY)).toBe("~3 days");
    expect(formatTimelineSpan(15 * DAY)).toBe("~2 weeks");
  });
});
