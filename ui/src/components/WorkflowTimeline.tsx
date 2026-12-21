import { useMemo, type ReactNode } from "react";
import type { Issue } from "@paperclipai/shared";
import { FileText, Link2 } from "lucide-react";
import { cn } from "../lib/utils";
import type { WorkUpdateStatus, WorkUpdateWorkflow } from "../lib/work-updates";
import {
  buildTimelineLayout,
  formatTimelineSpan,
  type TimelineBlock,
  type TimelineOutput,
  type TimelineOutputInput,
} from "../lib/work-updates-timeline";
import { deriveInitials } from "./Identity";
import { IssueLink } from "./WorkUpdatesInboxView";

const BLOCK_TONE: Record<WorkUpdateStatus, string> = {
  done: "border-green-300 bg-green-50 dark:border-green-800 dark:bg-green-950/40",
  failed: "border-dashed border-red-400 bg-red-50 dark:bg-red-950/30",
  cancelled: "border-dashed border-border bg-muted/60 text-muted-foreground",
  running: "border-violet-300 bg-violet-50 dark:border-violet-800 dark:bg-violet-950/40",
  waiting: "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40",
  review: "border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/40",
  todo: "border-border bg-card",
};

const STATUS_WORD: Record<WorkUpdateStatus, string> = {
  done: "done",
  failed: "blocked",
  cancelled: "cancelled",
  running: "running",
  waiting: "waiting on you",
  review: "in review",
  todo: "to do",
};

const LANE_ROW_HEIGHT = 60;
/** Rough width an output chip needs, as a percent of the axis, for stacking. */
const OUTPUT_CHIP_PCT = 22;

function identifierOf(issue: Pick<Issue, "id" | "identifier">) {
  return issue.identifier ?? issue.id.slice(0, 8);
}

function LaneLabel({ name, hint, you = false, icon }: { name: string; hint: string; you?: boolean; icon?: ReactNode }) {
  return (
    <div className="flex w-40 shrink-0 items-center gap-2 pr-3 sm:w-48">
      {icon ?? (
        <span
          className={cn(
            "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold",
            you ? "bg-foreground text-background" : "bg-muted text-foreground",
          )}
          aria-hidden="true"
        >
          {deriveInitials(name)}
        </span>
      )}
      <span className="min-w-0 leading-tight">
        <b className="block truncate text-[13px]">{name}</b>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </div>
  );
}

/** Axis area of one lane: grid lines, the "now" line, and absolutely placed children. */
function Track({
  height,
  tickLefts,
  nowLeft,
  children,
}: {
  height: number;
  tickLefts: number[];
  nowLeft: number | null;
  children: ReactNode;
}) {
  return (
    <div className="relative min-w-0 flex-1" style={{ height }}>
      {tickLefts.map((left) => (
        <div key={left} className="absolute inset-y-0 w-px bg-border/60" style={{ left: `${left}%` }} aria-hidden="true" />
      ))}
      {nowLeft !== null ? (
        <div
          className="absolute inset-y-0 border-l border-dashed border-violet-400"
          style={{ left: `${nowLeft}%` }}
          aria-hidden="true"
        />
      ) : null}
      {children}
    </div>
  );
}

/** Keep a box that starts near the right edge inside the track. */
function anchorStyle(left: number, width?: number) {
  if (width !== undefined) return { left: `${left}%`, width: `${width}%` };
  return left > 70 ? { right: `${100 - left}%` } : { left: `${left}%` };
}

function RunBlock({ block, issueLinkState }: { block: TimelineBlock; issueLinkState: unknown }) {
  const { run } = block;
  const duration = block.open ? "ongoing" : formatTimelineSpan(block.end - block.start).replace("~", "");
  return (
    <IssueLink
      issue={run.issue}
      issueLinkState={issueLinkState}
      className={cn(
        "absolute flex min-w-0 flex-col justify-center overflow-hidden rounded-lg border px-2 py-1 text-xs leading-4 hover:ring-2 hover:ring-ring/30",
        BLOCK_TONE[run.status],
        block.open && "rounded-r-none border-r-0",
      )}
      style={{
        ...anchorStyle(block.left, block.width),
        top: block.row * LANE_ROW_HEIGHT + 6,
        height: LANE_ROW_HEIGHT - 12,
      }}
    >
      <span className="truncate">
        <b>{identifierOf(run.issue)}</b> · {STATUS_WORD[run.status]} · {duration}
        {run.viaRoutine ? " · routine" : ""}
      </span>
      <span className="truncate text-muted-foreground" title={run.issue.title}>{run.issue.title}</span>
    </IssueLink>
  );
}

function OutputChip({ output, row }: { output: TimelineOutput; row: number }) {
  const Icon = output.kind === "link" ? Link2 : FileText;
  const content = (
    <>
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0">
        <b className="block truncate">{output.title}</b>
        <span className="text-muted-foreground">from {identifierOf(output.fromIssue)}</span>
      </span>
    </>
  );
  const className = "absolute flex max-w-[min(260px,40%)] items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-xs leading-4 no-underline text-inherit";
  const style = { ...anchorStyle(output.left), top: row * LANE_ROW_HEIGHT + 8 };
  return output.href ? (
    <a href={output.href} target="_blank" rel="noreferrer" className={cn(className, "hover:border-foreground/30")} style={style}>
      {content}
    </a>
  ) : (
    <div className={className} style={style}>{content}</div>
  );
}

function StatTile({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex min-w-[140px] flex-1 flex-col gap-0.5 rounded-xl border border-border bg-card px-4 py-3">
      <span className="text-xl font-bold tracking-tight">{value}</span>
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

export function WorkflowTimeline({
  workflow,
  outputs,
  outputsLoading,
  issueLinkState,
  assigneeName,
}: {
  workflow: Pick<WorkUpdateWorkflow, "root" | "runs" | "status">;
  outputs: TimelineOutputInput[];
  outputsLoading: boolean;
  issueLinkState: unknown;
  assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
}) {
  const layout = useMemo(
    () => buildTimelineLayout(workflow, { assigneeName, outputs }),
    [assigneeName, outputs, workflow],
  );
  const tickLefts = layout.ticks.map((tick) => tick.left);
  const owner = layout.ownerName ?? "Lead";
  const closed = workflow.status === "done" || workflow.status === "cancelled";
  const hasHandoffs = layout.handoffs.length > 0;

  // Stack output chips that would overlap.
  const outputRows = useMemo(() => {
    const rows: number[] = [];
    const rowEnds: number[] = [];
    for (const output of layout.outputs) {
      let row = rowEnds.findIndex((end) => end <= output.left);
      if (row === -1) row = rowEnds.length;
      rowEnds[row] = output.left + OUTPUT_CHIP_PCT;
      rows.push(row);
    }
    return { rows, count: Math.max(1, rowEnds.length) };
  }, [layout.outputs]);

  const { stats } = layout;

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto">
        <div className="flex min-w-[760px] flex-col">
          {/* Axis */}
          <div className="flex items-end border-b border-border pb-1.5">
            <div className="w-40 shrink-0 sm:w-48" />
            <div className="relative h-5 min-w-0 flex-1">
              {layout.ticks.map((tick, index) => (
                <span
                  key={tick.left}
                  className={cn(
                    "absolute whitespace-nowrap text-xs text-muted-foreground",
                    index === 0 ? "" : index === layout.ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
                  )}
                  style={{ left: `${tick.left}%` }}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          </div>

          {/* Lead lane: when each run was handed out */}
          {hasHandoffs ? (
            <div className="flex items-center border-b border-border/60 bg-violet-50/50 dark:bg-violet-950/20">
              <LaneLabel name={owner} hint="Lead · hands out runs" you={owner === "You"} />
              <Track height={LANE_ROW_HEIGHT} tickLefts={tickLefts} nowLeft={layout.nowLeft}>
                {layout.handoffs.map((handoff) => (
                  <div
                    key={handoff.run.issue.id}
                    className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                    style={{ left: `${handoff.left}%` }}
                    title={`${owner} → ${identifierOf(handoff.run.issue)}${handoff.retry ? " (retry)" : ""}: ${handoff.run.issue.title}`}
                  >
                    <span
                      className={cn(
                        "block h-3 w-3 rotate-45 rounded-[2px] border-2",
                        handoff.retry ? "border-red-400 bg-red-100 dark:bg-red-950" : "border-violet-500 bg-violet-200 dark:bg-violet-900",
                      )}
                    />
                  </div>
                ))}
                {!closed && layout.nowLeft !== null ? (
                  <span
                    className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-background/90 px-1.5 text-xs text-violet-700 dark:text-violet-300"
                    style={anchorStyle(Math.max(layout.nowLeft - 1, 0))}
                  >
                    <b>{owner}</b> · combining {stats.outputs} {stats.outputs === 1 ? "output" : "outputs"}
                  </span>
                ) : null}
              </Track>
            </div>
          ) : null}

          {/* One lane per agent */}
          {layout.lanes.map((lane) => {
            const laneRuns = lane.blocks.length;
            return (
              <div key={lane.key} className="flex items-center border-b border-border/60">
                <LaneLabel
                  name={lane.name}
                  hint={`${laneRuns} ${laneRuns === 1 ? "run" : "runs"}`}
                  you={lane.name === "You"}
                />
                <Track height={lane.rowCount * LANE_ROW_HEIGHT} tickLefts={tickLefts} nowLeft={layout.nowLeft}>
                  {lane.blocks.map((block) => (
                    <RunBlock key={block.run.issue.id} block={block} issueLinkState={issueLinkState} />
                  ))}
                </Track>
              </div>
            );
          })}

          {/* Outputs lane */}
          <div className="flex items-center bg-green-50/50 dark:bg-green-950/20">
            <LaneLabel
              name="Outputs"
              hint="Documents and links"
              icon={<FileText className="h-6 w-6 shrink-0 rounded-md bg-muted p-1 text-foreground" aria-hidden="true" />}
            />
            <Track height={outputRows.count * LANE_ROW_HEIGHT} tickLefts={tickLefts} nowLeft={layout.nowLeft}>
              {layout.outputs.length === 0 ? (
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  {outputsLoading ? "Loading outputs…" : "No outputs attached yet"}
                </span>
              ) : (
                layout.outputs.map((output, index) => (
                  <OutputChip key={output.key} output={output} row={outputRows.rows[index] ?? 0} />
                ))
              )}
            </Track>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <StatTile value={formatTimelineSpan(stats.spanMs)} label="From first run to latest update" />
        {hasHandoffs ? <StatTile value={String(stats.handoffs)} label={`Handoffs from ${owner}`} /> : null}
        <StatTile
          value={String(stats.failedRuns)}
          label={stats.failedRuns === 0
            ? "Failed runs"
            : stats.recoveredBy
              ? `Failed runs, recovered by ${identifierOf(stats.recoveredBy)}`
              : "Failed runs, not recovered yet"}
        />
        <StatTile value={String(stats.agents)} label={stats.agents === 1 ? "Agent involved" : "Agents involved"} />
        <StatTile
          value={outputsLoading ? "…" : String(stats.outputs)}
          label={closed ? "Outputs delivered" : `Outputs back with ${owner}`}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rotate-45 rounded-[2px] border-2 border-violet-500 bg-violet-200 dark:bg-violet-900" aria-hidden="true" />
          Handoff
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rotate-45 rounded-[2px] border-2 border-red-400 bg-red-100 dark:bg-red-950" aria-hidden="true" />
          Retry handoff
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-4 w-7 rounded-md border border-green-300 bg-green-50 dark:border-green-800 dark:bg-green-950/40" aria-hidden="true" />
          Finished run
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-4 w-7 rounded-md border border-dashed border-red-400 bg-red-50 dark:bg-red-950/30" aria-hidden="true" />
          Failed run
        </span>
        {layout.nowLeft !== null ? (
          <span className="inline-flex items-center gap-2">
            <span className="h-4 border-l border-dashed border-violet-400" aria-hidden="true" />
            Now
          </span>
        ) : null}
        <span className="sm:ml-auto">Select a run to open its task, transcript and output</span>
      </div>
    </div>
  );
}
