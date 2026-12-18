import { describe, expect, it } from "vitest";
import type { Approval, Issue } from "@paperclipai/shared";
import type { InboxWorkItem } from "./inbox";
import {
  buildAgentMapLayout,
  buildWorkUpdatesView,
  filterWorkUpdatesView,
  summarizeWorkflowRuns,
  workUpdateIssueStatus,
} from "./work-updates";

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    parentId: null,
    title: `Issue ${id}`,
    identifier: `LCH-${id}`,
    status: "todo",
    assigneeAgentId: null,
    assigneeUserId: null,
    isUnreadForMe: false,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  } as Issue;
}

const issueItem = (issue: Issue): InboxWorkItem => ({ kind: "issue", timestamp: 0, issue });
const context = { liveIssueIds: new Set<string>(), currentUserId: "user-1" };

describe("workUpdateIssueStatus", () => {
  it("maps issue state to work update statuses", () => {
    expect(workUpdateIssueStatus(makeIssue("1", { status: "done" }), context)).toBe("done");
    expect(workUpdateIssueStatus(makeIssue("1", { status: "blocked" }), context)).toBe("failed");
    expect(workUpdateIssueStatus(makeIssue("1", { status: "todo", assigneeUserId: "user-1" }), context)).toBe("waiting");
    expect(workUpdateIssueStatus(makeIssue("1", { status: "in_progress" }), context)).toBe("running");
    expect(
      workUpdateIssueStatus(makeIssue("1"), { ...context, liveIssueIds: new Set(["1"]) }),
    ).toBe("running");
    expect(workUpdateIssueStatus(makeIssue("1", { status: "in_review" }), context)).toBe("review");
    expect(workUpdateIssueStatus(makeIssue("1"), context)).toBe("todo");
  });

  it("does not treat a finished task assigned to the user as waiting", () => {
    expect(workUpdateIssueStatus(makeIssue("1", { status: "done", assigneeUserId: "user-1" }), context)).toBe("done");
  });
});

describe("buildWorkUpdatesView", () => {
  it("groups sub-tasks under their top-most ancestor and keeps lone issues as single runs", () => {
    const root = makeIssue("root", { status: "in_progress" });
    const middle = makeIssue("middle", { parentId: "root", status: "done" });
    const leaf = makeIssue("leaf", {
      parentId: "middle",
      status: "done",
      isUnreadForMe: true,
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const lone = makeIssue("lone", { status: "done" });
    const issueById = new Map([root, middle, leaf, lone].map((issue) => [issue.id, issue]));

    const view = buildWorkUpdatesView([leaf, lone, middle].map(issueItem), { issueById, ...context });

    expect(view.singleRuns.map((run) => run.issue.id)).toEqual(["lone"]);
    expect(view.workflows).toHaveLength(1);
    const [workflow] = view.workflows;
    expect(workflow!.rootId).toBe("root");
    expect(workflow!.root?.id).toBe("root");
    expect(workflow!.rootInList).toBe(false);
    expect(workflow!.status).toBe("running");
    expect(workflow!.runs.map((run) => [run.issue.id, run.depth])).toEqual([
      ["middle", 0],
      ["leaf", 1],
    ]);
    expect(workflow!.unreadCount).toBe(1);
  });

  it("puts approvals, failed runs and tasks waiting on the user into needs-you", () => {
    const approval = { kind: "approval", timestamp: 0, approval: { id: "a1" } as Approval } as InboxWorkItem;
    const waiting = makeIssue("w", { assigneeUserId: "user-1", parentId: "root" });
    const root = makeIssue("root", { status: "done" });
    const issueById = new Map([waiting, root].map((issue) => [issue.id, issue]));

    const view = buildWorkUpdatesView([approval, issueItem(waiting), issueItem(root)], { issueById, ...context });

    expect(view.needsYou).toHaveLength(2);
    // The waiting task still shows inside its workflow.
    expect(view.workflows[0]!.runs[0]!.status).toBe("waiting");
    expect(view.workflows[0]!.rootInList).toBe(true);
    expect(view.workflows[0]!.status).toBe("done");
  });

  it("attaches routine-execution issues to the workflow whose issue triggered the routine", () => {
    const root = makeIssue("root", { status: "in_progress" });
    const caller = makeIssue("caller", { parentId: "root", status: "done" });
    const routineIssue = makeIssue("routine", {
      originKind: "routine_execution",
      routineCallbackIssueId: "caller",
      status: "done",
    });
    const issueById = new Map([root, caller, routineIssue].map((issue) => [issue.id, issue]));

    const view = buildWorkUpdatesView([caller, routineIssue].map(issueItem), { issueById, ...context });

    expect(view.singleRuns).toHaveLength(0);
    expect(view.workflows).toHaveLength(1);
    expect(view.workflows[0]!.runs.map((run) => [run.issue.id, run.depth, run.viaRoutine])).toEqual([
      ["caller", 0, false],
      ["routine", 1, true],
    ]);
  });

  it("survives parent cycles", () => {
    const a = makeIssue("a", { parentId: "b" });
    const b = makeIssue("b", { parentId: "a" });
    const issueById = new Map([a, b].map((issue) => [issue.id, issue]));

    const view = buildWorkUpdatesView([a, b].map(issueItem), { issueById, ...context });
    expect(view.workflows.length + view.singleRuns.length).toBeGreaterThan(0);
  });
});

describe("filterWorkUpdatesView", () => {
  it("keeps workflows that have any run with the requested status", () => {
    const root = makeIssue("root", { status: "in_progress" });
    const failedChild = makeIssue("child", { parentId: "root", status: "blocked" });
    const lone = makeIssue("lone", { status: "done" });
    const issueById = new Map([root, failedChild, lone].map((issue) => [issue.id, issue]));
    const view = buildWorkUpdatesView([root, failedChild, lone].map(issueItem), { issueById, ...context });

    const failed = filterWorkUpdatesView(view, "failed");
    expect(failed.workflows).toHaveLength(1);
    expect(failed.singleRuns).toHaveLength(0);

    const done = filterWorkUpdatesView(view, "done");
    expect(done.workflows).toHaveLength(0);
    expect(done.singleRuns.map((run) => run.issue.id)).toEqual(["lone"]);
  });
});

describe("summarizeWorkflowRuns", () => {
  it("lists only non-zero statuses", () => {
    expect(
      summarizeWorkflowRuns({ waiting: 1, running: 0, failed: 2, review: 0, todo: 0, done: 1, cancelled: 0 }, 4),
    ).toBe("4 runs · 1 waiting · 2 failed · 1 done");
  });
});

describe("buildAgentMapLayout", () => {
  it("marks a run that follows an unfinished run as its retry", () => {
    const root = makeIssue("root", { status: "in_progress", assigneeAgentId: "cto" });
    const first = makeIssue("a", { parentId: "root", status: "blocked", assigneeAgentId: "be" });
    const second = makeIssue("b", {
      parentId: "root",
      status: "done",
      assigneeAgentId: "db",
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const third = makeIssue("c", {
      parentId: "root",
      status: "done",
      assigneeAgentId: "be",
      createdAt: new Date("2026-12-03T00:00:00.000Z"),
    });
    const issueById = new Map([root, first, second, third].map((issue) => [issue.id, issue]));
    const [workflow] = buildWorkUpdatesView([first, second, third].map(issueItem), { issueById, ...context }).workflows;

    const layout = buildAgentMapLayout(workflow!);

    expect(layout.rows.map((row) => [row.run.issue.id, row.retryOfPrevious])).toEqual([
      ["a", false],
      ["b", true],
      ["c", false],
    ]);
    expect(layout.agentCount).toBe(2);
    expect(layout.retryCount).toBe(1);
  });

  it("maps a lone task as its own single run", () => {
    const lone = makeIssue("lone", { status: "done", assigneeAgentId: "sa" });
    const layout = buildAgentMapLayout({ root: lone, runs: [], status: "done" });
    expect(layout.rows.map((row) => row.run.issue.id)).toEqual(["lone"]);
  });
});
