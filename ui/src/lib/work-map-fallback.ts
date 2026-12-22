import type { Issue, WorkMap, WorkMapEdge, WorkMapLane, WorkMapNode, WorkMapNodeStatus } from "@paperclipai/shared";
import { buildAgentMapLayout, type WorkUpdateStatus, type WorkUpdateWorkflow } from "./work-updates";

/**
 * A rough work map drawn only from issue links (parent tasks, routine hops, retries,
 * outputs), used until an agent has built the real one for an issue.
 */

export interface FallbackOutput {
  key: string;
  title: string;
  issueId: string;
}

const NODE_STATUS: Partial<Record<WorkUpdateStatus, WorkMapNodeStatus>> = {
  done: "done",
  failed: "failed",
  cancelled: "skipped",
  running: "running",
  waiting: "waiting",
};

function safeId(value: string) {
  return value.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 80);
}

function iso(value: Date | string | null | undefined) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function buildFallbackWorkMap(
  workflow: Pick<WorkUpdateWorkflow, "root" | "runs" | "status">,
  {
    assigneeName,
    outputsByIssueId = new Map(),
  }: {
    assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
    outputsByIssueId?: ReadonlyMap<string, FallbackOutput[]>;
  },
): WorkMap | null {
  const root = workflow.root;
  const { rows } = buildAgentMapLayout(workflow);
  if (!root && rows.length === 0) return null;

  const lanes: WorkMapLane[] = [];
  const laneIdFor = new Map<string, string>();
  const laneFor = (issue: Issue) => {
    const key = issue.assigneeAgentId ? `agent:${issue.assigneeAgentId}` : issue.assigneeUserId ? `user:${issue.assigneeUserId}` : "unassigned";
    let laneId = laneIdFor.get(key);
    if (!laneId) {
      laneId = safeId(`lane-${lanes.length}`);
      laneIdFor.set(key, laneId);
      lanes.push({
        id: laneId,
        kind: issue.assigneeUserId && !issue.assigneeAgentId ? "human" : "agent",
        label: assigneeName(issue) ?? "Unassigned",
        ...(issue.assigneeAgentId ? { agentId: issue.assigneeAgentId } : {}),
      });
    }
    return laneId;
  };

  const nodes: WorkMapNode[] = [];
  const edges: WorkMapEdge[] = [];
  const taskNode = (issue: Issue, status: WorkUpdateStatus | null, viaRoutine = false): WorkMapNode => ({
    id: safeId(`task-${issue.id}`),
    laneId: laneFor(issue),
    kind: "task",
    title: issue.title.slice(0, 200),
    ...(viaRoutine ? { detail: "Started by a routine this work triggered" } : {}),
    ...(status && NODE_STATUS[status] ? { status: NODE_STATUS[status] } : {}),
    ...(iso(issue.createdAt) ? { at: iso(issue.createdAt) } : {}),
    issueId: issue.id,
    ...(issue.identifier ? { issueIdentifier: issue.identifier } : {}),
  });

  const delegated = workflow.runs.length > 0;
  const rootNode = root ? taskNode(root, delegated ? null : workflow.status) : null;
  if (rootNode) nodes.push(rootNode);

  let outputsLane: string | null = null;
  const outputNodes: WorkMapNode[] = [];
  rows.forEach((row, index) => {
    const issue = row.run.issue;
    const node = delegated ? taskNode(issue, row.run.status, row.run.viaRoutine) : rootNode!;
    if (delegated) {
      nodes.push(node);
      const previous = rows[index - 1];
      if (row.retryOfPrevious && previous) {
        edges.push({ from: safeId(`task-${previous.run.issue.id}`), to: node.id, kind: "retry", label: "retry" });
      } else if (rootNode) {
        edges.push({ from: rootNode.id, to: node.id, kind: row.run.viaRoutine ? "creates" : "creates" });
      }
    }
    for (const output of (outputsByIssueId.get(issue.id) ?? []).slice(0, 3)) {
      outputsLane ??= "outputs";
      const outputNode: WorkMapNode = {
        id: safeId(`out-${output.key}`),
        laneId: "outputs",
        kind: "output",
        title: output.title.slice(0, 200),
        ref: output.title.slice(0, 400),
        issueId: issue.id,
        ...(issue.identifier ? { issueIdentifier: issue.identifier } : {}),
      };
      outputNodes.push(outputNode);
      edges.push({ from: node.id, to: outputNode.id, kind: "produces" });
    }
  });
  nodes.push(...outputNodes);
  if (outputsLane) lanes.push({ id: "outputs", kind: "system", label: "Outputs", subtitle: "Documents and links" });

  if (rootNode && delegated) {
    const closed = workflow.status === "done" || workflow.status === "cancelled";
    const result: WorkMapNode = {
      id: "result",
      laneId: rootNode.laneId,
      kind: "result",
      title: closed ? "Task closed" : `Back with ${lanes.find((lane) => lane.id === rootNode.laneId)?.label ?? "the lead"}`,
      ...(NODE_STATUS[workflow.status] ? { status: NODE_STATUS[workflow.status] } : {}),
      ...(root?.identifier ? { issueIdentifier: root.identifier } : {}),
    };
    nodes.push(result);
    const leaves = outputNodes.length > 0 ? outputNodes : nodes.filter((node) => node.kind === "task" && node.id !== rootNode.id);
    for (const leaf of leaves) edges.push({ from: leaf.id, to: result.id, kind: "flow" });
  }

  return {
    version: 1,
    summary: root ? `Auto-drawn from issue links for ${root.identifier ?? "this task"}.` : "Auto-drawn from issue links.",
    lanes: lanes.slice(0, 24),
    nodes: nodes.slice(0, 80),
    edges,
  };
}
