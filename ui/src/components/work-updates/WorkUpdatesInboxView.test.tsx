// @vitest-environment jsdom

import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Approval, HeartbeatRun, Issue } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWorkUpdatesView } from "../../lib/work-updates";
import type { InboxWorkItem } from "../../lib/inbox";
import { WorkUpdatesInboxView, type WorkUpdatesInboxViewProps } from "./WorkUpdatesInboxView";

vi.mock("@/lib/router", () => ({
  Link: ({ children, className, style, to }: ComponentProps<"a"> & { to?: string }) => (
    <a className={className} style={style} href={String(to ?? "#")}>{children}</a>
  ),
}));

vi.mock("../../api/issues", () => ({
  issuesApi: {
    listAttachments: vi.fn(async (issueId: string) =>
      issueId === "done-run"
        ? [{ id: "att-1", originalFilename: "login-report.md", contentPath: "/api/attachments/att-1/content", createdAt: new Date() }]
        : []),
    listWorkProducts: vi.fn(async () => []),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    identifier: `LCH-${id}`,
    parentId: null,
    title: `Task ${id}`,
    status: "todo",
    projectId: null,
    assigneeAgentId: null,
    assigneeUserId: null,
    isUnreadForMe: false,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  } as Issue;
}

const agentNames: Record<string, string> = { cto: "CTO", be: "Backend Engineer", sa: "Support Agent", vc: "Video Creator" };
const agentRoles: Record<string, string> = { cto: "cto", be: "engineer", sa: "general", vc: "general" };

function baseProps(view: WorkUpdatesInboxViewProps["view"], overrides: Partial<WorkUpdatesInboxViewProps> = {}): WorkUpdatesInboxViewProps {
  return {
    view,
    loading: false,
    emptyMessage: "Work updates zero.",
    tab: "mine",
    onTabChange: () => {},
    searchQuery: "",
    onSearchChange: () => {},
    unreadCount: 0,
    onMarkAllRead: () => {},
    markAllPending: false,
    groupByControl: <button type="button">Group by: Workflow</button>,
    statusFilter: null,
    onStatusFilterChange: () => {},
    issueLinkState: null,
    currentUserId: "user-1",
    agents: {
      name: (id) => (id ? agentNames[id] ?? null : null),
      role: (id) => (id ? agentRoles[id] ?? null : null),
    },
    projectName: () => null,
    issueById: new Map(),
    needsYou: {
      approve: vi.fn(),
      reject: vi.fn(),
      approvalPending: false,
      approveJoin: vi.fn(),
      rejectJoin: vi.fn(),
      joinPending: false,
      retryRun: vi.fn(),
      isRetrying: () => false,
    },
    onMarkIssuesRead: () => {},
    ...overrides,
  };
}

function buttonByText(scope: ParentNode, text: string) {
  return [...scope.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("WorkUpdatesInboxView (Option 5)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(props: WorkUpdatesInboxViewProps) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <WorkUpdatesInboxView {...props} />
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  function fixture() {
    const parent = makeIssue("parent", { title: "gather staging login data", status: "in_progress", assigneeAgentId: "cto" });
    const failed = makeIssue("failed-run", { parentId: "parent", status: "blocked", assigneeAgentId: "be" });
    const done = makeIssue("done-run", {
      parentId: "parent",
      status: "done",
      assigneeAgentId: "be",
      isUnreadForMe: true,
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const lone = makeIssue("lone", { status: "done", assigneeAgentId: "sa", title: "Daily API docs refresh" });
    const run = {
      id: "run-1",
      agentId: "vc",
      createdAt: new Date("2026-12-03T00:00:00.000Z"),
      error: "API Error: Request rejected (429)",
      errorCode: null,
      contextSnapshot: { issueId: "lone" },
    } as unknown as HeartbeatRun;
    const approval = {
      id: "approval-1",
      type: "hire_agent",
      status: "pending",
      payload: { name: "Support Agent" },
      requestedByAgentId: "cto",
      createdAt: new Date("2026-12-03T00:00:00.000Z"),
      updatedAt: new Date("2026-12-03T00:00:00.000Z"),
    } as unknown as Approval;
    const issueById = new Map([parent, failed, done, lone].map((issue) => [issue.id, issue]));
    const items: InboxWorkItem[] = [
      { kind: "approval", timestamp: 0, approval },
      { kind: "failed_run", timestamp: 0, run },
      ...[failed, done, lone].map((issue) => ({ kind: "issue" as const, timestamp: 0, issue })),
    ];
    const view = buildWorkUpdatesView(items, { issueById, liveIssueIds: new Set(), currentUserId: "user-1" });
    return { view, issueById, run };
  }

  it("renders the design's header, scope, status filters and three sections", async () => {
    const { view, issueById } = fixture();
    await render(baseProps(view, { issueById }));

    const text = container.textContent ?? "";
    expect(container.querySelector("h1")?.textContent).toBe("Work updates");
    expect(container.querySelector('input[placeholder="Search tasks, agents, outputs…"]')).not.toBeNull();
    for (const label of ["Mine", "Recent", "Unread", "All", "Needs you", "Running", "Failed", "Done", "Mark all as read"]) {
      expect(buttonByText(container, label), label).toBeDefined();
    }
    expect(container.querySelector('[aria-label="Scope"] button[aria-pressed="true"]')?.textContent).toBe("Mine");
    expect(text).toContain("Approvals and failed runs that stopped a workflow");
    expect(text).toContain("A parent task and every agent it pulled in");
    expect(text).toContain("Tasks one agent handled without a handoff");
  });

  it("renders needs-you cards with the design's chips, meta line and actions", async () => {
    const { view, issueById, run } = fixture();
    const props = baseProps(view, { issueById });
    await render(props);

    const needs = container.querySelector('[aria-labelledby="wu-needs"]')!;
    const cards = [...needs.querySelectorAll("article")];
    expect(cards).toHaveLength(2);
    const failedCard = cards.find((card) => card.textContent?.includes("Retry run"))!;
    expect(failedCard.textContent).toContain("Video Creator");
    expect(failedCard.textContent).toContain("Daily API docs refresh");
    expect(failedCard.textContent).toContain("Request rejected (429)");
    expect(failedCard.querySelector('a[href="/agents/vc/runs/run-1"]')?.textContent).toBe("View transcript");

    await act(async () => {
      buttonByText(failedCard, "Retry run")!.click();
    });
    expect(props.needsYou.retryRun).toHaveBeenCalledWith(run);

    const approvalCard = cards.find((card) => card.textContent?.includes("Review request"))!;
    expect(approvalCard.textContent).toContain("Waiting on you");
    await act(async () => {
      buttonByText(approvalCard, "Approve")!.click();
    });
    expect(props.needsYou.approve).toHaveBeenCalledWith("approval-1");
  });

  it("opens the agent map for a workflow in one click, then switches to the delegation timeline", async () => {
    const { view, issueById } = fixture();
    await render(baseProps(view, { issueById }));

    const workflowCard = [...container.querySelectorAll('[aria-labelledby="wu-flows"] article')][0]!;
    await act(async () => {
      buttonByText(workflowCard, "Map")!.click();
    });
    await flush();

    const dialog = () => document.body.querySelector('[role="dialog"]')!;
    let text = dialog().textContent ?? "";
    expect(text).toContain("Agent map for LCH-parent");
    expect(text).toContain("Task in");
    expect(text).toContain("Leadership");
    expect(text).toContain("Engineering");
    expect(text).toContain("Delegated 2 runs; retried after 1 failure");
    expect(text).toContain("retry");
    expect(text).toContain("login-report.md");
    expect(text).toContain("CTO holds 1 output; LCH-parent is still open");

    await act(async () => {
      buttonByText(dialog().querySelector('nav[aria-label="Switch view"]')!, "Timeline")!.click();
    });
    await flush();
    text = dialog().textContent ?? "";
    expect(text).toContain("Timeline for LCH-parent");
    // The lead's handoff card folds the retry in, like the design.
    expect(text).toContain("CTO → LCH-failed-run, then a retry as LCH-done-run");
    expect(text).toContain("CTO · combining 1 output");
    expect(text).toContain("back to CTO");
    expect(text).toContain("LCH-failed-run · failed");
    expect(text).toContain("Failed runs, recovered by LCH-done-run");
    expect(text).toContain("Handoffs from CTO");
    // Delegation is drawn with arrows between cards, not duration bars.
    expect(dialog().querySelectorAll("svg line").length).toBeGreaterThan(4);
  });

  it("opens a lone task's timeline from its row", async () => {
    const { view, issueById } = fixture();
    await render(baseProps(view, { issueById }));

    const row = [...container.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes("Daily API docs refresh"))!;
    await act(async () => {
      row.querySelector<HTMLButtonElement>('button[aria-label="Timeline"]')!.click();
    });
    await flush();
    const text = document.body.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(text).toContain("Support Agent");
    expect(text).toContain("LCH-lone · done");
    expect(text).not.toContain("Handoffs from");
  });

  it("shows the empty message inside the design layout", async () => {
    await render(baseProps({ needsYou: [], workflows: [], singleRuns: [] }));
    expect(container.textContent).toContain("Work updates zero.");
    expect(container.querySelector("h1")?.textContent).toBe("Work updates");
  });
});
