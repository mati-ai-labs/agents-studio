import type { Issue } from "@paperclipai/shared";
import {
  buildAgentMapLayout,
  isEarlierAttemptStatus,
  workUpdateActivityAt,
  type WorkUpdateRun,
  type WorkUpdateWorkflow,
} from "./work-updates";

/**
 * Geometry for the Work Updates delegation timeline (Option 4). Lanes run top to
 * bottom (lead, one per agent, outputs); work moves left to right in the order it
 * was handed out:
 *
 *   lead lane    [CTO → A, then a retry as B]        [CTO → C]      [CTO · combining 2 outputs]
 *                    │                 │                 │                   ▲
 *   agent lanes  [A failed] ┄retry┄▶ [B failed]       [C done]               │
 *   outputs                                            [out C] ─────────────┘ back to CTO
 *
 * All values are CSS pixels inside the timeline canvas.
 */

export const TIMELINE = {
  laneHeight: 120,
  laneGap: 16,
  cardTop: 20,
  cardHeight: 80,
  runWidth: 220,
  outputWidth: 200,
  /** x where the first run card starts (lane labels sit to its left). */
  trackStart: 250,
  /** Horizontal step between handoffs; retries sit closer to the run they retry. */
  step: 270,
  retryStep: 150,
  finalWidth: 200,
  rightPad: 40,
  axisHeight: 56,
} as const;

export interface TimelineLaneGeometry {
  key: string;
  kind: "lead" | "agent" | "outputs";
  name: string;
  /** Agent or user id, for the avatar colour. */
  colorKey: string | null;
  top: number;
}

export interface TimelineRunGeometry {
  run: WorkUpdateRun;
  laneIndex: number;
  x: number;
  y: number;
  /** Where the lead's arrow enters the card. */
  arrowX: number;
  retryOfPrevious: boolean;
}

export interface TimelineHandoffCard {
  runs: WorkUpdateRun[];
  viaRoutine: boolean;
  x: number;
  width: number;
}

export interface TimelineRetryLink {
  from: TimelineRunGeometry;
  to: TimelineRunGeometry;
}

export interface TimelineOutputGeometry<T> {
  output: T;
  extra: number;
  run: TimelineRunGeometry;
  x: number;
  y: number;
}

export interface TimelineTickGeometry {
  x: number;
  label: string;
}

export interface TimelineGeometry<T> {
  width: number;
  height: number;
  lanes: TimelineLaneGeometry[];
  handoffs: TimelineHandoffCard[];
  runs: TimelineRunGeometry[];
  retries: TimelineRetryLink[];
  outputs: TimelineOutputGeometry<T>[];
  final: { x: number; open: boolean };
  ticks: TimelineTickGeometry[];
  axisY: number;
  stats: {
    spanMs: number;
    handoffs: number;
    failedRuns: number;
    recoveredBy: Pick<Issue, "id" | "identifier"> | null;
    agents: number;
    outputs: number;
  };
}

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/** "2w ago", "3d ago", "Today" — like the design's axis. */
export function relativeDayLabel(time: number, now: number): string {
  const days = Math.floor((now - time) / (24 * 60 * 60 * 1000));
  if (days <= 0) return "Today";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function formatTimelineSpan(spanMs: number): string {
  const hours = spanMs / (60 * 60 * 1000);
  if (hours < 1) return `~${Math.max(1, Math.round(spanMs / 60000))} min`;
  if (hours < 36) return `~${Math.round(hours)} ${Math.round(hours) === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  if (days < 14) return `~${days} days`;
  return `~${Math.round(days / 7)} weeks`;
}

export function buildTimelineGeometry<T extends { issueId: string }>(
  workflow: Pick<WorkUpdateWorkflow, "root" | "runs" | "status">,
  {
    assigneeName,
    outputsByIssueId = new Map(),
    now = Date.now(),
  }: {
    assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
    outputsByIssueId?: ReadonlyMap<string, T[]>;
    now?: number;
  },
): TimelineGeometry<T> {
  const T_ = TIMELINE;
  const { rows } = buildAgentMapLayout(workflow);
  const hasLead = workflow.runs.length > 0;
  const root = workflow.root;

  const lanes: TimelineLaneGeometry[] = [];
  const laneTop = (index: number) => index * (T_.laneHeight + T_.laneGap);
  if (hasLead && root) {
    lanes.push({
      key: "lead",
      kind: "lead",
      name: assigneeName(root) ?? "Lead",
      colorKey: root.assigneeAgentId ?? root.assigneeUserId ?? null,
      top: 0,
    });
  }
  const laneIndexByKey = new Map<string, number>();
  for (const row of rows) {
    const issue = row.run.issue;
    const key = issue.assigneeAgentId ? `agent:${issue.assigneeAgentId}` : issue.assigneeUserId ? `user:${issue.assigneeUserId}` : "unassigned";
    if (laneIndexByKey.has(key)) continue;
    laneIndexByKey.set(key, lanes.length);
    lanes.push({
      key,
      kind: "agent",
      name: assigneeName(issue) ?? "Unassigned",
      colorKey: issue.assigneeAgentId ?? issue.assigneeUserId ?? null,
      top: laneTop(lanes.length),
    });
  }
  const outputsLaneIndex = lanes.length;
  lanes.push({ key: "outputs", kind: "outputs", name: "Outputs", colorKey: null, top: laneTop(outputsLaneIndex) });

  // Runs, left to right in hand-out order.
  const runs: TimelineRunGeometry[] = [];
  let x = T_.trackStart;
  rows.forEach((row, index) => {
    if (index > 0) x += row.retryOfPrevious ? T_.retryStep : T_.step;
    const issue = row.run.issue;
    const key = issue.assigneeAgentId ? `agent:${issue.assigneeAgentId}` : issue.assigneeUserId ? `user:${issue.assigneeUserId}` : "unassigned";
    const laneIndex = laneIndexByKey.get(key)!;
    runs.push({
      run: row.run,
      laneIndex,
      x,
      y: laneTop(laneIndex) + T_.cardTop,
      arrowX: x + (row.retryOfPrevious ? 150 : 100),
      retryOfPrevious: row.retryOfPrevious,
    });
  });

  // Lead cards: one per handoff, folding its retries in ("→ A, then a retry as B").
  const handoffs: TimelineHandoffCard[] = [];
  if (hasLead) {
    let group: TimelineRunGeometry[] = [];
    const flush = () => {
      if (group.length === 0) return;
      const first = group[0]!;
      const last = group[group.length - 1]!;
      const start = first.x + 70;
      handoffs.push({
        runs: group.map((entry) => entry.run),
        viaRoutine: first.run.viaRoutine,
        x: start,
        width: Math.max(T_.runWidth - 20, last.arrowX + 30 - start),
      });
      group = [];
    };
    for (const entry of runs) {
      if (!entry.retryOfPrevious) flush();
      group.push(entry);
    }
    flush();
  }

  const retries: TimelineRetryLink[] = [];
  runs.forEach((entry, index) => {
    if (entry.retryOfPrevious && index > 0) retries.push({ from: runs[index - 1]!, to: entry });
  });

  const outputs: TimelineOutputGeometry<T>[] = [];
  for (const entry of runs) {
    const produced = outputsByIssueId.get(entry.run.issue.id) ?? [];
    if (produced.length === 0) continue;
    outputs.push({
      output: produced[0]!,
      extra: produced.length - 1,
      run: entry,
      x: entry.x + 20,
      y: laneTop(outputsLaneIndex) + T_.cardTop,
    });
  }

  const lastX = runs.length > 0 ? runs[runs.length - 1]!.x : T_.trackStart;
  const open = workflow.status !== "done" && workflow.status !== "cancelled";
  // A little extra room so the last handoff card and the final card don't touch.
  const finalX = hasLead ? lastX + T_.step + 16 : lastX;
  const width = (hasLead ? finalX + T_.finalWidth : lastX + T_.runWidth) + T_.rightPad;
  const axisY = laneTop(lanes.length) + 8;

  // Axis: one tick per handoff (deduped labels), plus the final column.
  const ticks: TimelineTickGeometry[] = [];
  for (const entry of runs) {
    const time = toTime(entry.run.issue.createdAt) ?? workUpdateActivityAt(entry.run.issue);
    const label = relativeDayLabel(time, now);
    if (ticks[ticks.length - 1]?.label === label) continue;
    ticks.push({ x: entry.x + 100, label });
  }
  if (hasLead) {
    const label = open ? "Today" : relativeDayLabel(root ? workUpdateActivityAt(root) : now, now);
    if (ticks[ticks.length - 1]?.label !== label) ticks.push({ x: finalX + 100, label });
  }

  const times = rows.flatMap((row) => {
    const issue = row.run.issue;
    return [toTime(issue.createdAt), workUpdateActivityAt(issue)].filter((value): value is number => value !== null);
  });
  const lastFailedIndex = rows.reduce((last, row, index) => (isEarlierAttemptStatus(row.run.status) ? index : last), -1);
  const recoveredBy = lastFailedIndex >= 0
    ? rows.slice(lastFailedIndex + 1).find((row) => row.run.status === "done")?.run.issue ?? null
    : null;

  return {
    width,
    height: axisY + T_.axisHeight,
    lanes,
    handoffs,
    runs,
    retries,
    outputs,
    final: { x: finalX, open },
    ticks,
    axisY,
    stats: {
      spanMs: times.length > 0 ? Math.max(...times) - Math.min(...times) : 0,
      handoffs: hasLead ? runs.length : 0,
      failedRuns: rows.filter((row) => isEarlierAttemptStatus(row.run.status)).length,
      recoveredBy,
      agents: lanes.filter((lane) => lane.kind === "agent" && lane.key !== "unassigned").length,
      outputs: [...outputsByIssueId.values()].reduce((count, list) => count + list.length, 0),
    },
  };
}
