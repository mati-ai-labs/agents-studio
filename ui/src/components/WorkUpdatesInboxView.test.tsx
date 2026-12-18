// @vitest-environment jsdom

import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWorkUpdatesView } from "../lib/work-updates";
import { WorkUpdatesInboxView } from "./WorkUpdatesInboxView";

vi.mock("@/lib/router", () => ({
  Link: ({ children, className, ...props }: ComponentProps<"a">) => (
    <a className={className} href={String((props as { to?: string }).to ?? "#")}>{children}</a>
  ),
}));

vi.mock("../api/issues", () => ({
  issuesApi: {
    listAttachments: vi.fn(async (issueId: string) =>
      issueId === "done-run"
        ? [{ id: "att-1", originalFilename: "login-report.md", contentPath: "/api/attachments/att-1/content" }]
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

describe("WorkUpdatesInboxView agent map", () => {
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

  it("opens the agent map for a workflow in one click and shows runs, retries and outputs", async () => {
    const parent = makeIssue("parent", { title: "gather staging login data", status: "in_progress", assigneeAgentId: "cto" });
    const failed = makeIssue("failed-run", { parentId: "parent", status: "blocked", assigneeAgentId: "be" });
    const done = makeIssue("done-run", {
      parentId: "parent",
      status: "done",
      assigneeAgentId: "be",
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const lone = makeIssue("lone", { status: "done", assigneeAgentId: "sa" });
    const issueById = new Map([parent, failed, done, lone].map((issue) => [issue.id, issue]));
    const view = buildWorkUpdatesView(
      [failed, done, lone].map((issue) => ({ kind: "issue" as const, timestamp: 0, issue })),
      { issueById, liveIssueIds: new Set(), currentUserId: "user-1" },
    );
    const agentNames: Record<string, string> = { cto: "CTO", be: "Backend Engineer", sa: "Support Agent" };

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <WorkUpdatesInboxView
            view={view}
            statusFilter={null}
            onStatusFilterChange={() => {}}
            issueLinkState={null}
            currentUserId="user-1"
            agentName={(id) => (id ? agentNames[id] ?? null : null)}
            projectName={() => null}
            renderNeedsYouItem={() => null}
            onMarkIssuesRead={() => {}}
          />
        </QueryClientProvider>,
      );
    });

    const mapButtons = [...container.querySelectorAll("button")].filter((button) =>
      /^(Agent map|Map)$/.test(button.textContent?.trim() ?? ""),
    );
    // One on the workflow card, one on the single-agent run row.
    expect(mapButtons).toHaveLength(2);

    await act(async () => {
      mapButtons[0]!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog!.textContent ?? "";
    expect(text).toContain("gather staging login data");
    expect(text).toContain("Delegated 2 runs; retried after 1 failure");
    expect(text).toContain("retry");
    expect(text).toContain("login-report.md");
    expect(text).toContain("CTO holds 1 output; LCH-parent is still open");
  });
});
