import type { Issue } from "@paperclipai/shared";
import type { InboxWorkItem } from "./inbox";

/**
 * View model for the "Workflow" layout of Work Updates: things that need the
 * user, multi-agent workflows (a parent task plus every sub-task it pulled
 * in), and single-agent runs that never handed off.
 */

export type WorkUpdateStatus = "waiting" | "running" | "failed" | "review" | "todo" | "done" | "cancelled";
export type WorkUpdateStatusFilter = "needs_you" | "running" | "failed" | "done";

export interface WorkUpdateStatusContext {
  liveIssueIds: ReadonlySet<string>;
  currentUserId: string | null;
}

export interface WorkUpdateRun {
  issue: Issue;
  /** 0 = direct child of the workflow root. */
  depth: number;
  status: WorkUpdateStatus;
  /** Created by a routine that an issue in this workflow triggered (webhook/API), not a sub-task. */
  viaRoutine: boolean;
}

export interface WorkUpdateWorkflow {
  key: string;
  /** Top-most known ancestor. Null when the list only references it by id. */
  root: Issue | null;
  rootId: string;
  rootInList: boolean;
  status: WorkUpdateStatus;
  runs: WorkUpdateRun[];
  counts: Record<WorkUpdateStatus, number>;
  unreadCount: number;
  latestActivityAt: number;
}

export interface WorkUpdatesView {
  needsYou: InboxWorkItem[];
  workflows: WorkUpdateWorkflow[];
  singleRuns: Array<{ issue: Issue; status: WorkUpdateStatus }>;
}

const MAX_ANCESTOR_DEPTH = 12;

/**
 * The issue this one hangs off in a workflow: its parent task, or for routine-execution
 * issues (which have no parent) the issue whose webhook/API call started the routine.
 */
export function workUpdateUpstreamIssueId(issue: Pick<Issue, "parentId" | "routineCallbackIssueId">): string | null {
  return issue.parentId ?? issue.routineCallbackIssueId ?? null;
}

function toTime(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

export function workUpdateActivityAt(issue: Issue): number {
  return toTime(issue.lastActivityAt ?? issue.lastExternalCommentAt ?? issue.updatedAt);
}

export function workUpdateIssueStatus(issue: Issue, context: WorkUpdateStatusContext): WorkUpdateStatus {
  if (issue.status === "done") return "done";
  if (issue.status === "cancelled") return "cancelled";
  if (issue.status === "blocked") return "failed";
  if (context.currentUserId && issue.assigneeUserId === context.currentUserId) return "waiting";
  if (context.liveIssueIds.has(issue.id) || issue.status === "in_progress") return "running";
  if (issue.status === "in_review") return "review";
  return "todo";
}

function emptyCounts(): Record<WorkUpdateStatus, number> {
  return { waiting: 0, running: 0, failed: 0, review: 0, todo: 0, done: 0, cancelled: 0 };
}

/** Workflow-level status: open work first, then the root's own outcome. */
function workflowStatus(root: Issue | null, counts: Record<WorkUpdateStatus, number>, context: WorkUpdateStatusContext) {
  if (counts.running > 0) return "running";
  const rootStatus = root ? workUpdateIssueStatus(root, context) : null;
  if (rootStatus && rootStatus !== "todo") return rootStatus;
  if (counts.waiting > 0) return "waiting";
  if (counts.failed > 0) return "failed";
  if (counts.review > 0) return "review";
  if (counts.todo > 0) return "todo";
  return rootStatus ?? "done";
}

export function buildWorkUpdatesView(
  items: InboxWorkItem[],
  {
    issueById,
    ...context
  }: WorkUpdateStatusContext & { issueById: ReadonlyMap<string, Issue> },
): WorkUpdatesView {
  const needsYou: InboxWorkItem[] = [];
  const listedIssues: Issue[] = [];

  for (const item of items) {
    // Work map build tasks are bookkeeping for the map itself, not work to show.
    if (item.kind === "issue" && item.issue.originKind === "work_map_build") continue;
    if (item.kind === "issue") {
      listedIssues.push(item.issue);
      if (workUpdateIssueStatus(item.issue, context) === "waiting") needsYou.push(item);
    } else {
      needsYou.push(item);
    }
  }

  const listedById = new Map(listedIssues.map((issue) => [issue.id, issue]));
  const lookup = (id: string): Issue | null => issueById.get(id) ?? listedById.get(id) ?? null;

  // Ancestor chain from the issue's parent up to the root (closest first).
  const ancestorsOf = (issue: Issue): string[] => {
    const chain: string[] = [];
    let parentId = workUpdateUpstreamIssueId(issue);
    while (parentId && chain.length < MAX_ANCESTOR_DEPTH && !chain.includes(parentId)) {
      chain.push(parentId);
      const parent = lookup(parentId);
      parentId = parent ? workUpdateUpstreamIssueId(parent) : null;
    }
    return chain;
  };

  const rootIdByIssueId = new Map<string, string>();
  const depthByIssueId = new Map<string, number>();
  const membersByRootId = new Map<string, Issue[]>();
  for (const issue of listedIssues) {
    const ancestors = ancestorsOf(issue);
    const rootId = ancestors.length > 0 ? ancestors[ancestors.length - 1]! : issue.id;
    rootIdByIssueId.set(issue.id, rootId);
    depthByIssueId.set(issue.id, Math.max(0, ancestors.length - 1));
    const members = membersByRootId.get(rootId) ?? [];
    members.push(issue);
    membersByRootId.set(rootId, members);
  }

  const workflows: WorkUpdateWorkflow[] = [];
  const singleRuns: WorkUpdatesView["singleRuns"] = [];
  const emittedRoots = new Set<string>();

  for (const issue of listedIssues) {
    const rootId = rootIdByIssueId.get(issue.id)!;
    if (emittedRoots.has(rootId)) continue;
    emittedRoots.add(rootId);

    const members = membersByRootId.get(rootId) ?? [];
    const runs = members
      .filter((member) => member.id !== rootId)
      .sort((a, b) => toTime(a.createdAt) - toTime(b.createdAt))
      .map((member) => ({
        issue: member,
        depth: depthByIssueId.get(member.id) ?? 0,
        status: workUpdateIssueStatus(member, context),
        viaRoutine: !member.parentId && !!member.routineCallbackIssueId,
      }));

    if (runs.length === 0) {
      singleRuns.push({ issue, status: workUpdateIssueStatus(issue, context) });
      continue;
    }

    const root = lookup(rootId);
    const counts = emptyCounts();
    for (const run of runs) counts[run.status] += 1;
    const rootInList = listedById.has(rootId);
    const tracked = rootInList && root ? [root, ...runs.map((run) => run.issue)] : runs.map((run) => run.issue);

    workflows.push({
      key: `workflow:${rootId}`,
      root,
      rootId,
      rootInList,
      status: workflowStatus(root, counts, context),
      runs,
      counts,
      unreadCount: tracked.filter((member) => member.isUnreadForMe).length,
      latestActivityAt: Math.max(...tracked.map(workUpdateActivityAt)),
    });
  }

  workflows.sort((a, b) => b.latestActivityAt - a.latestActivityAt);
  return { needsYou, workflows, singleRuns };
}

function matchesStatusFilter(status: WorkUpdateStatus, filter: WorkUpdateStatusFilter): boolean {
  if (filter === "needs_you") return status === "waiting";
  return status === filter;
}

export function filterWorkUpdatesView(view: WorkUpdatesView, filter: WorkUpdateStatusFilter | null): WorkUpdatesView {
  if (!filter) return view;
  if (filter === "needs_you") return { needsYou: view.needsYou, workflows: [], singleRuns: [] };
  return {
    needsYou: filter === "failed" ? view.needsYou.filter((item) => item.kind === "failed_run") : [],
    workflows: view.workflows.filter(
      (workflow) =>
        matchesStatusFilter(workflow.status, filter)
        || workflow.runs.some((run) => matchesStatusFilter(run.status, filter)),
    ),
    singleRuns: view.singleRuns.filter((run) => matchesStatusFilter(run.status, filter)),
  };
}

export function summarizeWorkflowRuns(counts: Record<WorkUpdateStatus, number>, total: number): string {
  const parts = [`${total} ${total === 1 ? "run" : "runs"}`];
  const labels: Array<[WorkUpdateStatus, string]> = [
    ["running", "running"],
    ["waiting", "waiting"],
    ["failed", "failed"],
    ["review", "in review"],
    ["done", "done"],
  ];
  for (const [status, label] of labels) {
    if (counts[status] > 0) parts.push(`${counts[status]} ${label}`);
  }
  return parts.join(" · ");
}

export interface AgentMapRow {
  run: WorkUpdateRun;
  /** The previous run in the map didn't finish, so this one is drawn as its retry. */
  retryOfPrevious: boolean;
}

export interface AgentMapLayout {
  rows: AgentMapRow[];
  agentCount: number;
  retryCount: number;
}

/**
 * Rows for the agent map. A workflow maps its runs; a lone task (no runs) maps
 * itself as the single run so every task can open a map.
 */
export function buildAgentMapLayout(
  workflow: Pick<WorkUpdateWorkflow, "root" | "runs" | "status">,
): AgentMapLayout {
  const runs: WorkUpdateRun[] = workflow.runs.length > 0
    ? workflow.runs
    : workflow.root
      ? [{ issue: workflow.root, depth: 0, status: workflow.status, viaRoutine: false }]
      : [];
  const rows = runs.map((run, index) => {
    const previous = runs[index - 1];
    return {
      run,
      retryOfPrevious: !!previous && isEarlierAttemptStatus(previous.status) && !run.viaRoutine,
    };
  });
  const agentKeys = new Set(
    runs.map((run) => run.issue.assigneeAgentId ?? run.issue.assigneeUserId ?? "unassigned"),
  );
  return {
    rows,
    agentCount: agentKeys.size,
    retryCount: rows.filter((row) => row.retryOfPrevious).length,
  };
}

export function isEarlierAttemptStatus(status: WorkUpdateStatus): boolean {
  return status === "failed" || status === "cancelled";
}
