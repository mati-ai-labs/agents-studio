import type { Issue } from "@paperclipai/shared";
import {
  buildAgentMapLayout,
  isEarlierAttemptStatus,
  workUpdateActivityAt,
  type WorkUpdateRun,
  type WorkUpdateWorkflow,
} from "./work-updates";

/**
 * Swimlane timeline for one task (Work Updates "Timeline" view): a lane per
 * agent, a block per run placed on a real time axis, the lead's handoffs as
 * markers, and outputs pinned to when they were produced.
 */

export interface TimelineBlock {
  run: WorkUpdateRun;
  start: number;
  end: number;
  /** Still open: the block runs up to "now". */
  open: boolean;
  /** Percent of the axis. */
  left: number;
  width: number;
  /** Sub-row inside the lane, so overlapping runs don't cover each other. */
  row: number;
}

export interface TimelineLane {
  key: string;
  name: string;
  blocks: TimelineBlock[];
  rowCount: number;
}

export interface TimelineHandoff {
  run: WorkUpdateRun;
  at: number;
  left: number;
  retry: boolean;
}

export interface TimelineOutput {
  key: string;
  title: string;
  href: string | null;
  kind: "document" | "link";
  fromIssue: Pick<Issue, "id" | "identifier">;
  at: number;
  left: number;
}

export interface TimelineTick {
  left: number;
  label: string;
}

export interface TimelineStats {
  spanMs: number;
  handoffs: number;
  failedRuns: number;
  /** First finished run after the last failure, if any. */
  recoveredBy: Pick<Issue, "id" | "identifier"> | null;
  agents: number;
  outputs: number;
}

export interface TimelineLayout {
  start: number;
  end: number;
  ownerName: string | null;
  handoffs: TimelineHandoff[];
  lanes: TimelineLane[];
  outputs: TimelineOutput[];
  ticks: TimelineTick[];
  nowLeft: number | null;
  stats: TimelineStats;
}

export interface TimelineOutputInput {
  key: string;
  title: string;
  href: string | null;
  kind: "document" | "link";
  issueId: string;
  createdAt: Date | string | null;
}

/** Narrowest block, in percent of the axis, so short runs stay clickable. */
const MIN_BLOCK_WIDTH = 6;
const MIN_SPAN_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function runSpan(run: WorkUpdateRun, now: number): { start: number; end: number; open: boolean } {
  const issue = run.issue;
  const start = toTime(issue.startedAt) ?? toTime(issue.createdAt) ?? workUpdateActivityAt(issue);
  const closedAt = toTime(issue.completedAt) ?? toTime(issue.cancelledAt);
  const finished = run.status === "done" || run.status === "cancelled" || run.status === "failed";
  if (closedAt) return { start, end: Math.max(start, closedAt), open: false };
  if (finished) return { start, end: Math.max(start, workUpdateActivityAt(issue)), open: false };
  return { start, end: Math.max(start, now), open: true };
}

function formatTick(time: number, spanMs: number): string {
  const date = new Date(time);
  if (spanMs <= 2 * DAY_MS) {
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatTimelineSpan(spanMs: number): string {
  const hours = spanMs / (60 * 60 * 1000);
  if (hours < 1) return `~${Math.max(1, Math.round(spanMs / 60000))} min`;
  if (hours < 36) return `~${Math.round(hours)} ${Math.round(hours) === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  if (days < 14) return `~${days} days`;
  return `~${Math.round(days / 7)} weeks`;
}

export function buildTimelineLayout(
  workflow: Pick<WorkUpdateWorkflow, "root" | "runs" | "status">,
  {
    assigneeName,
    outputs = [],
    now = Date.now(),
    tickCount = 4,
  }: {
    assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
    outputs?: TimelineOutputInput[];
    now?: number;
    tickCount?: number;
  },
): TimelineLayout {
  const { rows } = buildAgentMapLayout(workflow);
  const spans = rows.map((row) => ({ row, ...runSpan(row.run, now) }));
  const issueById = new Map(rows.map((row) => [row.run.issue.id, row.run.issue]));
  const outputTimes = outputs.map((output) => {
    const producer = issueById.get(output.issueId);
    const fallback = producer ? workUpdateActivityAt(producer) : now;
    return { output, at: toTime(output.createdAt) ?? fallback };
  });

  const rootStart = workflow.root ? toTime(workflow.root.createdAt) : null;
  const allTimes = [
    ...spans.flatMap((span) => [span.start, span.end]),
    ...outputTimes.map((entry) => entry.at),
    ...(workflow.runs.length > 0 && rootStart ? [rootStart] : []),
    // An open task's axis runs up to today, so you can see how long it has been idle.
    ...(workflow.status !== "done" && workflow.status !== "cancelled" ? [now] : []),
  ];
  let start = allTimes.length > 0 ? Math.min(...allTimes) : now - MIN_SPAN_MS;
  let end = allTimes.length > 0 ? Math.max(...allTimes) : now;
  if (end - start < MIN_SPAN_MS) {
    const pad = (MIN_SPAN_MS - (end - start)) / 2;
    start -= pad;
    end += pad;
  }
  const span = end - start;
  const pct = (time: number) => Math.min(100, Math.max(0, ((time - start) / span) * 100));

  // Lanes by assignee, in order of first appearance.
  const lanes: TimelineLane[] = [];
  const laneByKey = new Map<string, TimelineLane>();
  for (const { row, start: runStart, end: runEnd, open } of spans) {
    const issue = row.run.issue;
    const key = issue.assigneeAgentId
      ? `agent:${issue.assigneeAgentId}`
      : issue.assigneeUserId
        ? `user:${issue.assigneeUserId}`
        : "unassigned";
    let lane = laneByKey.get(key);
    if (!lane) {
      lane = { key, name: assigneeName(issue) ?? "Unassigned", blocks: [], rowCount: 1 };
      laneByKey.set(key, lane);
      lanes.push(lane);
    }
    const left = pct(runStart);
    const width = Math.min(100 - left, Math.max(MIN_BLOCK_WIDTH, pct(runEnd) - left));
    // Greedy packing: first sub-row whose last block ends before this one starts.
    let rowIndex = 0;
    while (lane.blocks.some((block) => block.row === rowIndex && block.left + block.width > left)) rowIndex += 1;
    lane.blocks.push({ run: row.run, start: runStart, end: runEnd, open, left, width, row: rowIndex });
    lane.rowCount = Math.max(lane.rowCount, rowIndex + 1);
  }

  const handoffs: TimelineHandoff[] = workflow.runs.length > 0
    ? rows.map((row) => {
      const at = toTime(row.run.issue.createdAt) ?? spans.find((span) => span.row === row)!.start;
      return { run: row.run, at, left: pct(at), retry: row.retryOfPrevious };
    })
    : [];

  const timelineOutputs: TimelineOutput[] = outputTimes
    .sort((a, b) => a.at - b.at)
    .map(({ output, at }) => {
      const producer = issueById.get(output.issueId);
      return {
        key: output.key,
        title: output.title,
        href: output.href,
        kind: output.kind,
        fromIssue: producer ?? { id: output.issueId, identifier: null },
        at,
        left: pct(at),
      };
    });

  const ticks: TimelineTick[] = Array.from({ length: tickCount }, (_, index) => {
    const time = start + (span * index) / Math.max(1, tickCount - 1);
    return { left: (index / Math.max(1, tickCount - 1)) * 100, label: formatTick(time, span) };
  });

  const failedRows = rows.filter((row) => isEarlierAttemptStatus(row.run.status));
  const lastFailedIndex = rows.reduce((last, row, index) => (isEarlierAttemptStatus(row.run.status) ? index : last), -1);
  const recovered = lastFailedIndex >= 0
    ? rows.slice(lastFailedIndex + 1).find((row) => row.run.status === "done")?.run.issue ?? null
    : null;
  const runTimes = spans.flatMap((entry) => [entry.start, entry.end]);

  return {
    start,
    end,
    ownerName: workflow.root ? assigneeName(workflow.root) : null,
    handoffs,
    lanes,
    outputs: timelineOutputs,
    ticks,
    nowLeft: now >= start && now <= end ? pct(now) : null,
    stats: {
      spanMs: runTimes.length > 0 ? Math.max(...runTimes) - Math.min(...runTimes) : 0,
      handoffs: handoffs.length,
      failedRuns: failedRows.length,
      recoveredBy: recovered,
      agents: lanes.filter((lane) => lane.key !== "unassigned").length,
      outputs: timelineOutputs.length,
    },
  };
}
