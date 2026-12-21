import { Fragment, useMemo, type CSSProperties, type ReactNode } from "react";
import type { Issue } from "@paperclipai/shared";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { timeAgo } from "../../lib/timeAgo";
import { cn } from "../../lib/utils";
import {
  buildAgentMapLayout,
  isEarlierAttemptStatus,
  workUpdateActivityAt,
  type WorkUpdateWorkflow,
} from "../../lib/work-updates";
import {
  TIMELINE,
  buildTimelineGeometry,
  formatTimelineSpan,
  type TimelineGeometry,
} from "../../lib/work-updates-timeline";
import {
  Avatar,
  DocIcon,
  IssueId,
  IssueLink,
  LinkIcon,
  STATUS_META,
  StatusChip,
  agentRoleGroup,
  issueIdText,
  type AssigneeName,
} from "./primitives";
import { useRunOutputs, type RunOutput } from "./useRunOutputs";

export type TaskView = "map" | "timeline";
export type TaskViewTarget = Pick<WorkUpdateWorkflow, "root" | "runs" | "status" | "latestActivityAt">;

type AssigneeKey = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;

interface ViewProps {
  target: TaskViewTarget;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  assigneeKey: AssigneeKey;
  agentRole: (issue: Pick<Issue, "assigneeAgentId">) => string | null;
  outputsByIssueId: Map<string, RunOutput[]>;
  outputsLoading: boolean;
}

const VIEWS: Array<{ value: TaskView; label: string }> = [
  { value: "map", label: "Agent map" },
  { value: "timeline", label: "Timeline" },
];

export function TaskViewDialog({
  target,
  view,
  onViewChange,
  onClose,
  issueLinkState,
  assigneeName,
  assigneeKey,
  agentRole,
  projectName,
}: {
  target: TaskViewTarget | null;
  view: TaskView;
  onViewChange: (view: TaskView) => void;
  onClose: () => void;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  assigneeKey: AssigneeKey;
  agentRole: (issue: Pick<Issue, "assigneeAgentId">) => string | null;
  projectName: (projectId: string | null) => string | null;
}) {
  const runIssues = useMemo(() => {
    if (!target) return [];
    const layout = buildAgentMapLayout(target);
    return layout.rows.map((row) => row.run.issue);
  }, [target]);
  const { byIssueId, loading } = useRunOutputs(runIssues, !!target);

  if (!target) return null;
  const root = target.root;
  const project = projectName(root?.projectId ?? null);
  const id = root ? issueIdText(root) : "this task";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="wu max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-[min(1720px,calc(100%-2rem))]">
        <div className="flex min-w-0 flex-wrap items-end justify-between gap-6 px-6 pb-5 pt-6 sm:px-10 sm:pt-8">
          <div className="flex min-w-0 flex-col gap-1.5 pr-8">
            <div className="wu-eyebrow">Agent Studio · Work updates</div>
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusChip status={target.status} dot />
              {root ? <IssueId issue={root} /> : null}
              <DialogTitle className="m-0 text-2xl font-bold tracking-[-0.01em]">{root?.title ?? "Parent task"}</DialogTitle>
            </div>
            <DialogDescription className="m-0 text-sm wu-muted">
              {view === "map"
                ? `Agent map for ${id}: who was called, what each run did, and what came back.`
                : `Timeline for ${id}: who handed off to whom, in the order work was handed out.`}
              {project ? ` ${project} ·` : ""} updated {timeAgo(new Date(target.latestActivityAt))}
            </DialogDescription>
          </div>
          <nav aria-label="Switch view" className="wu-segment">
            {VIEWS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-current={option.value === view ? "page" : undefined}
                onClick={() => onViewChange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </nav>
        </div>
        <div className="min-w-0 px-6 pb-8 sm:px-10">
          {view === "map" ? (
            <AgentMapView
              target={target}
              issueLinkState={issueLinkState}
              assigneeName={assigneeName}
              assigneeKey={assigneeKey}
              agentRole={agentRole}
              outputsByIssueId={byIssueId}
              outputsLoading={loading}
            />
          ) : (
            <TimelineView
              target={target}
              issueLinkState={issueLinkState}
              assigneeName={assigneeName}
              assigneeKey={assigneeKey}
              agentRole={agentRole}
              outputsByIssueId={byIssueId}
              outputsLoading={loading}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Agent map (Option 2): Task in → Leadership → runs → Outputs → Result                        */
/* ------------------------------------------------------------------------------------------ */

const MAP = {
  cardHeight: 112,
  rowGap: 48,
  /** Lane band | gap | band | gap | …: lanes flex, connector gaps are fixed (the arrows are drawn in px). */
  columns: ["minmax(200px,1fr)", "48px", "minmax(230px,1.1fr)", "32px", "minmax(290px,1.45fr)", "64px", "minmax(210px,1fr)", "32px", "minmax(210px,1fr)"],
  minWidth: 1250,
};

function mostCommon(values: Array<string | null>): string | null {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  for (const [value, count] of counts) if (!best || count > counts.get(best)!) best = value;
  return best;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function AgentMapView({ target, issueLinkState, assigneeName, assigneeKey, agentRole, outputsByIssueId, outputsLoading }: ViewProps) {
  const layout = buildAgentMapLayout(target);
  const rows = layout.rows;
  const root = target.root;
  const owner = root ? assigneeName(root) ?? "Unassigned" : "Unassigned";
  const failedRuns = rows.filter((row) => isEarlierAttemptStatus(row.run.status)).length;
  const totalOutputs = rows.reduce((count, row) => count + (outputsByIssueId.get(row.run.issue.id)?.length ?? 0), 0);
  const closed = target.status === "done" || target.status === "cancelled";
  const leadGroup = (root && agentRole(root) && agentRoleGroup(agentRole(root))) || "Leadership";
  const runsGroup = agentRoleGroup(mostCommon(rows.map((row) => agentRole(row.run.issue)))) ?? "Runs";
  const rowCount = Math.max(1, rows.length);
  const spanHeight = rowCount * MAP.cardHeight + (rowCount - 1) * MAP.rowGap;
  const rowCenter = (index: number) => index * (MAP.cardHeight + MAP.rowGap) + MAP.cardHeight / 2;
  const outputRows = rows.map((row, index) => ({ index, outputs: outputsByIssueId.get(row.run.issue.id) ?? [] }))
    .filter((entry) => entry.outputs.length > 0);
  const spanRows = `2 / span ${rowCount}`;
  const delegated = rows.length > 0 && target.runs.length > 0;

  const band = (column: number, background: string) => (
    <div
      aria-hidden="true"
      style={{
        gridColumn: column,
        gridRow: `1 / span ${rowCount + 1}`,
        background,
        borderRadius: 16,
        margin: "-12px 0 -16px",
      }}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="overflow-x-auto pb-2">
        <div
          className="relative grid"
          style={{
            gridTemplateColumns: MAP.columns.join(" "),
            gridTemplateRows: `auto repeat(${rowCount}, ${MAP.cardHeight}px)`,
            rowGap: MAP.rowGap,
            minWidth: MAP.minWidth,
            paddingTop: 12,
            paddingBottom: 16,
          }}
        >
          {band(1, "var(--wu-lane-neutral)")}
          {band(3, "var(--wu-lane-lead)")}
          {band(5, "var(--wu-lane-runs)")}
          {band(7, "var(--wu-lane-neutral)")}
          {band(9, "var(--wu-lane-result)")}

          <LaneTitle column={1} title="Task in" />
          <LaneTitle column={3} title={leadGroup} hint={delegated ? "1 agent · orchestrator" : "handled directly"} />
          <LaneTitle column={5} title={runsGroup} hint={`${plural(layout.agentCount, "agent")} · ${plural(rows.length, "run")}`} />
          <LaneTitle column={7} title="Outputs" hint={outputsLoading ? "loading…" : plural(totalOutputs, "artifact")} />
          <LaneTitle column={9} title="Result" />

          {/* Task in */}
          <div style={{ gridColumn: 1, gridRow: spanRows, alignSelf: "center", padding: "0 16px" }}>
            {root ? (
              <div className="wu-node" style={{ minHeight: 120, minWidth: 0 }}>
                <span className="min-w-0">
                  <span className="text-[11px] font-bold tracking-[.08em] wu-muted">TASK</span>
                  <br />
                  <IssueLink issue={root} issueLinkState={issueLinkState} className="font-semibold hover:underline">
                    <b className="line-clamp-3">{root.title}</b>
                  </IssueLink>
                  <IssueId issue={root} />
                </span>
              </div>
            ) : null}
          </div>

          {/* Task → lead */}
          <div style={{ gridColumn: 2, gridRow: spanRows, position: "relative" }}>
            <ConnectorLine x1={-16} y1={spanHeight / 2} x2={64} y2={spanHeight / 2} head />
          </div>

          {/* Lead */}
          <div style={{ gridColumn: 3, gridRow: spanRows, alignSelf: "center", padding: "0 16px" }}>
            <div className="wu-node wu-node-lead" style={{ minHeight: 128 }}>
              <Avatar name={owner} colorKey={root ? assigneeKey(root) : null} you={owner === "You"} />
              <span className="min-w-0">
                <b>{owner}</b> · orchestrator
                <br />
                {delegated
                  ? `Delegated ${plural(rows.length, "run")}${failedRuns > 0 ? `; retried after ${plural(failedRuns, "failure")}` : ""}`
                  : "Handled it directly"}
                <br />
                <StatusChip status={target.status} dot />
              </span>
            </div>
          </div>

          {/* Lead → each run (bus) */}
          <div style={{ gridColumn: 4, gridRow: spanRows, position: "relative" }}>
            <ConnectorLine x1={-16} y1={spanHeight / 2} x2={8} y2={spanHeight / 2} />
            {rowCount > 1 ? <ConnectorLine x1={8} y1={rowCenter(0)} x2={8} y2={rowCenter(rowCount - 1)} /> : null}
            {rows.map((row, index) => (
              <ConnectorLine key={row.run.issue.id} x1={8} y1={rowCenter(index)} x2={48} y2={rowCenter(index)} head />
            ))}
          </div>

          {/* Runs */}
          {rows.map((row, index) => {
            const { run } = row;
            const name = assigneeName(run.issue) ?? "Unassigned";
            const unfinished = isEarlierAttemptStatus(run.status);
            const outputs = outputsByIssueId.get(run.issue.id) ?? [];
            return (
              <div key={run.issue.id} style={{ gridColumn: 5, gridRow: index + 2, padding: "0 16px", position: "relative" }}>
                {row.retryOfPrevious ? (
                  <div className="absolute flex items-center gap-2" style={{ top: -MAP.rowGap, left: 172, height: MAP.rowGap }}>
                    <svg width="8" height={MAP.rowGap} aria-hidden="true" style={{ overflow: "visible" }}>
                      <line x1="4" y1="0" x2="4" y2={MAP.rowGap - 6} className="wu-retry" strokeWidth="2" strokeDasharray="6 6" />
                      <path d={`M0 ${MAP.rowGap - 8} L4 ${MAP.rowGap} L8 ${MAP.rowGap - 8} Z`} className="wu-retry-fill" />
                    </svg>
                    <span className="wu-retry-label">retry</span>
                  </div>
                ) : null}
                <IssueLink
                  issue={run.issue}
                  issueLinkState={issueLinkState}
                  className={cn(
                    "wu-node h-full hover:shadow-sm",
                    unfinished ? "wu-node-failed" : run.status === "done" ? "wu-node-done" : "wu-node-open",
                  )}
                >
                  <Avatar name={name} colorKey={assigneeKey(run.issue)} you={name === "You"} />
                  <span className="min-w-0">
                    <b>{name}</b> · <IssueId issue={run.issue} />
                    {run.viaRoutine ? <span className="wu-muted"> · routine</span> : null}
                    <span className="block truncate" title={run.issue.title}>{run.issue.title}</span>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <StatusChip status={run.status} dot />
                      <span className="wu-muted">
                        {timeAgo(new Date(workUpdateActivityAt(run.issue)))}
                        {unfinished && outputs.length === 0 && !outputsLoading ? " · no output" : ""}
                      </span>
                    </span>
                  </span>
                </IssueLink>
              </div>
            );
          })}

          {/* Run → its output */}
          {outputRows.map(({ index }) => (
            <div key={`run-out-${index}`} style={{ gridColumn: 6, gridRow: index + 2, position: "relative" }}>
              <ConnectorLine x1={-16} y1={MAP.cardHeight / 2} x2={80} y2={MAP.cardHeight / 2} head />
            </div>
          ))}

          {/* Outputs */}
          {outputRows.map(({ index, outputs }) => (
            <div key={`out-${index}`} style={{ gridColumn: 7, gridRow: index + 2, padding: "0 16px", display: "flex", flexDirection: "column", justifyContent: "center", gap: 4 }}>
              <OutputNode output={outputs[0]!} from={rows[index]!.run.issue} owner={owner} />
              {outputs.length > 1 ? (
                <IssueLink issue={rows[index]!.run.issue} issueLinkState={issueLinkState} className="pl-1 text-xs wu-muted hover:underline">
                  +{outputs.length - 1} more
                </IssueLink>
              ) : null}
            </div>
          ))}

          {/* Outputs → result */}
          <div style={{ gridColumn: 8, gridRow: spanRows, position: "relative" }}>
            {outputRows.map(({ index }) => (
              <ConnectorLine key={index} x1={-16} y1={rowCenter(index)} x2={8} y2={rowCenter(index)} />
            ))}
            {outputRows.length > 0 ? (
              <>
                <ConnectorLine
                  x1={8}
                  y1={Math.min(rowCenter(outputRows[0]!.index), spanHeight / 2)}
                  x2={8}
                  y2={Math.max(rowCenter(outputRows[outputRows.length - 1]!.index), spanHeight / 2)}
                />
                <ConnectorLine x1={8} y1={spanHeight / 2} x2={48} y2={spanHeight / 2} head />
              </>
            ) : null}
          </div>

          {/* Result */}
          <div style={{ gridColumn: 9, gridRow: spanRows, alignSelf: "center", padding: "0 16px" }}>
            <div className={cn("wu-node", closed ? "wu-node-done" : "wu-node-open")} style={{ minHeight: 128 }}>
              <Avatar name={owner} colorKey={root ? assigneeKey(root) : null} you={owner === "You"} />
              <span className="min-w-0">
                <b>Result</b>
                <br />
                {closed
                  ? `${root ? issueIdText(root) : "The task"} is ${target.status === "done" ? "done" : "cancelled"}`
                  : `${owner} holds ${plural(totalOutputs, "output")}; ${root ? issueIdText(root) : "the task"} is still open`}
                <br />
                <StatusChip status={target.status} label={closed ? undefined : "In progress"} dot />
              </span>
            </div>
          </div>
        </div>
      </div>

      <Legend
        items={[
          <><Swatch className="wu-node-done" />Finished run</>,
          <><Swatch className="wu-node-failed" />Failed run</>,
          <><svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true" fill="none" strokeWidth="2" className="wu-arrow"><path d="M1 5h22M19 1l4 4-4 4" /></svg>Handoff</>,
          <><svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true" fill="none" strokeWidth="2" strokeDasharray="4 4" className="wu-retry"><path d="M1 5h26" /></svg>Retry</>,
          <><DocIcon />Document</>,
          <><LinkIcon />Link</>,
        ]}
        hint="Select any run to read its brief, transcript and output"
      />
    </div>
  );
}

function LaneTitle({ column, title, hint }: { column: number; title: string; hint?: string }) {
  return (
    <div className="wu-lane-title" style={{ gridColumn: column, gridRow: 1, padding: "0 16px", position: "relative" }}>
      {title}
      {hint ? <small>{hint}</small> : null}
    </div>
  );
}

/** Straight connector inside a relatively positioned cell; coordinates in px. */
function ConnectorLine({ x1, y1, x2, y2, head = false, dashed = false }: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  head?: boolean;
  dashed?: boolean;
}) {
  const left = Math.min(x1, x2) - 6;
  const top = Math.min(y1, y2) - 6;
  const width = Math.abs(x2 - x1) + 12;
  const height = Math.abs(y2 - y1) + 12;
  const ax1 = x1 - left;
  const ay1 = y1 - top;
  const ax2 = x2 - left;
  const ay2 = y2 - top;
  const angle = Math.atan2(ay2 - ay1, ax2 - ax1);
  const headLength = 8;
  const endX = head ? ax2 - Math.cos(angle) * 4 : ax2;
  const endY = head ? ay2 - Math.sin(angle) * 4 : ay2;
  const p1 = `${ax2},${ay2}`;
  const p2 = `${ax2 - headLength * Math.cos(angle - 0.45)},${ay2 - headLength * Math.sin(angle - 0.45)}`;
  const p3 = `${ax2 - headLength * Math.cos(angle + 0.45)},${ay2 - headLength * Math.sin(angle + 0.45)}`;
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      style={{ position: "absolute", left, top, overflow: "visible", pointerEvents: "none" }}
    >
      <line
        x1={ax1}
        y1={ay1}
        x2={endX}
        y2={endY}
        className={dashed ? "wu-retry" : "wu-arrow"}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={dashed ? "6 6" : undefined}
      />
      {head ? <polygon points={`${p1} ${p2} ${p3}`} className={dashed ? "wu-retry-fill" : "wu-arrow-fill"} /> : null}
    </svg>
  );
}

function OutputNode({ output, from, owner, style }: { output: RunOutput; from: Issue; owner: string | null; style?: CSSProperties }) {
  const body = (
    <>
      {output.kind === "link" ? <LinkIcon /> : <DocIcon />}
      <span className="min-w-0">
        <b className="block truncate" title={output.title}>{output.title}</b>
        <span className="wu-muted">from {issueIdText(from)}{owner ? ` · to ${owner}` : ""}</span>
      </span>
    </>
  );
  const className = "wu-node";
  const nodeStyle = { height: 80, ...style };
  return output.href ? (
    <a href={output.href} target="_blank" rel="noreferrer" className={cn(className, "wu-plain hover:shadow-sm")} style={nodeStyle}>
      {body}
    </a>
  ) : (
    <div className={className} style={nodeStyle}>{body}</div>
  );
}

function Swatch({ className }: { className: string }) {
  return <span className={cn("inline-block rounded-md", className)} style={{ width: 28, height: 18, background: undefined }} aria-hidden="true" />;
}

function Legend({ items, hint }: { items: ReactNode[]; hint: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] wu-text-2">
      {items.map((item, index) => (
        <span key={index} className="inline-flex items-center gap-2">{item}</span>
      ))}
      <span className="wu-muted sm:ml-auto">{hint}</span>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Timeline (Option 4): delegation over time                                                   */
/* ------------------------------------------------------------------------------------------ */

function TimelineView({ target, issueLinkState, assigneeName, assigneeKey, agentRole, outputsByIssueId, outputsLoading }: ViewProps) {
  const geometry: TimelineGeometry<RunOutput> = buildTimelineGeometry(target, {
    assigneeName,
    outputsByIssueId,
  });
  const { stats } = geometry;
  const root = target.root;
  const owner = root ? assigneeName(root) ?? "Lead" : "Lead";
  const leadLane = geometry.lanes.find((lane) => lane.kind === "lead");
  const outputsLane = geometry.lanes.find((lane) => lane.kind === "outputs")!;
  const C = TIMELINE;
  const cardBottom = (top: number) => top + C.cardTop + C.cardHeight;
  const cardMid = (top: number) => top + C.cardTop + C.cardHeight / 2;
  const lastOutput = geometry.outputs[geometry.outputs.length - 1];
  const finalCenter = geometry.final.x + 84;

  return (
    <div className="flex flex-col gap-6">
      <div className="overflow-x-auto pb-2">
        <div className="relative" style={{ width: geometry.width, height: geometry.height }}>
          {/* Lane bands and labels */}
          {geometry.lanes.map((lane, index) => (
            <Fragment key={lane.key}>
              <div
                aria-hidden="true"
                className="absolute left-0 right-0"
                style={{
                  top: lane.top,
                  height: C.laneHeight,
                  borderRadius: 16,
                  background: index % 2 === 0 ? "var(--wu-surface)" : "var(--wu-subtle)",
                }}
              />
              <div className="absolute flex items-center gap-2.5 text-[13px]" style={{ left: 16, top: lane.top + 40, width: 216 }}>
                {lane.kind === "outputs" ? <DocIcon /> : <Avatar name={lane.name} colorKey={lane.colorKey} you={lane.name === "You"} />}
                <span className="flex min-w-0 flex-col">
                  <b className="truncate font-semibold">{lane.name}</b>
                  <span className="text-xs wu-muted">
                    {lane.kind === "outputs"
                      ? "Documents and links"
                      : lane.kind === "lead"
                        ? (root && agentRoleGroup(agentRole(root))) || "Lead"
                        : agentRoleGroup(agentRole(geometry.runs.find((entry) => geometry.lanes[entry.laneIndex] === lane)?.run.issue ?? { assigneeAgentId: null })) || "Agent"}
                  </span>
                </span>
              </div>
            </Fragment>
          ))}

          {/* Lead → run arrows */}
          {leadLane
            ? geometry.runs.map((entry) => (
              <ConnectorLine
                key={`down-${entry.run.issue.id}`}
                x1={entry.arrowX}
                y1={cardBottom(leadLane.top)}
                x2={entry.arrowX}
                y2={entry.y - 1}
                head
              />
            ))
            : null}

          {/* Retry elbows */}
          {geometry.retries.map(({ from, to }) => {
            const sameLane = from.laneIndex === to.laneIndex;
            const fromRight = from.x + C.runWidth;
            const fromMid = from.y + C.cardHeight / 2;
            return (
              <Fragment key={`retry-${to.run.issue.id}`}>
                {sameLane ? (
                  <ConnectorLine x1={fromRight} y1={fromMid} x2={to.x - 2} y2={fromMid} head dashed />
                ) : (
                  <>
                    <ConnectorLine x1={fromRight} y1={fromMid} x2={to.arrowX - 40} y2={fromMid} dashed />
                    <ConnectorLine
                      x1={to.arrowX - 40}
                      y1={fromMid}
                      x2={to.arrowX - 40}
                      y2={to.y > from.y ? to.y - 1 : to.y + C.cardHeight + 1}
                      head
                      dashed
                    />
                  </>
                )}
                <span
                  className="wu-retry-label absolute"
                  style={sameLane
                    ? { left: fromRight + 4, top: fromMid - 22 }
                    : { left: to.arrowX - 28, top: (fromMid + (to.y > from.y ? to.y : to.y + C.cardHeight)) / 2 - 8 }}
                >
                  retry
                </span>
              </Fragment>
            );
          })}

          {/* Run → output arrows, and outputs chained back to the lead */}
          {geometry.outputs.map((entry, index) => {
            const next = geometry.outputs[index + 1];
            const arrowX = entry.run.x + 120;
            return (
              <Fragment key={`o-${entry.run.run.issue.id}`}>
                <ConnectorLine x1={arrowX} y1={entry.run.y + C.cardHeight} x2={arrowX} y2={entry.y - 1} head />
                {next ? (
                  <ConnectorLine
                    x1={entry.x + C.outputWidth}
                    y1={cardMid(outputsLane.top)}
                    x2={next.x - 2}
                    y2={cardMid(outputsLane.top)}
                    head
                  />
                ) : null}
              </Fragment>
            );
          })}
          {leadLane && lastOutput ? (
            <>
              <ConnectorLine
                x1={lastOutput.x + C.outputWidth}
                y1={cardMid(outputsLane.top)}
                x2={finalCenter}
                y2={cardMid(outputsLane.top)}
              />
              <ConnectorLine x1={finalCenter} y1={cardMid(outputsLane.top)} x2={finalCenter} y2={cardBottom(leadLane.top) + 1} head />
              <span
                className="absolute text-right text-xs wu-text-2"
                style={{ left: finalCenter - 92, top: (cardBottom(leadLane.top) + cardMid(outputsLane.top)) / 2 - 8, width: 84 }}
              >
                back to {owner}
              </span>
            </>
          ) : null}

          {/* Lead handoff cards */}
          {leadLane
            ? geometry.handoffs.map((handoff) => {
              const [first, ...retries] = handoff.runs;
              return (
                <div
                  key={`h-${first!.issue.id}`}
                  className="wu-node wu-node-handoff absolute"
                  style={{ left: handoff.x, top: leadLane.top + C.cardTop, width: handoff.width, height: C.cardHeight }}
                >
                  <span className="min-w-0">
                    <b>{handoff.viaRoutine ? "Routine webhook" : owner}</b> → {issueIdText(first!.issue)}
                    {retries.length > 0
                      ? `, then ${retries.length === 1 ? "a retry" : `${retries.length} retries`} as ${retries.map((run) => issueIdText(run.issue)).join(", ")}`
                      : ""}
                  </span>
                </div>
              );
            })
            : null}
          {leadLane ? (
            <div
              className="wu-node wu-node-handoff absolute"
              style={{ left: geometry.final.x, top: leadLane.top + C.cardTop, width: C.finalWidth, height: C.cardHeight }}
            >
              <span className="min-w-0">
                {geometry.final.open ? (
                  <>
                    <b>{owner}</b> · combining {plural(stats.outputs, "output")}
                    <br />
                    {root ? issueIdText(root) : "Task"} {STATUS_META[target.status].word}
                  </>
                ) : (
                  <>
                    <b>{owner}</b> · closed {root ? issueIdText(root) : "the task"}
                    <br />
                    {STATUS_META[target.status].label}
                  </>
                )}
              </span>
            </div>
          ) : null}

          {/* Run cards */}
          {geometry.runs.map((entry) => {
            const { run } = entry;
            const unfinished = isEarlierAttemptStatus(run.status);
            const age = timeAgo(new Date(workUpdateActivityAt(run.issue))).replace(/ ago$/, "");
            return (
              <IssueLink
                key={run.issue.id}
                issue={run.issue}
                issueLinkState={issueLinkState}
                className={cn(
                  "wu-node absolute hover:shadow-sm",
                  unfinished ? "wu-node-failed" : run.status === "done" ? "wu-node-done-fill" : "wu-node-open",
                )}
                style={{ left: entry.x, top: entry.y, width: C.runWidth, height: C.cardHeight, padding: "10px 12px" }}
              >
                <span className="min-w-0">
                  <b>{issueIdText(run.issue)}</b> · {STATUS_META[run.status].word} · {age}
                  {run.viaRoutine ? " · routine" : ""}
                  <span className="block truncate" title={run.issue.title}>{run.issue.title}</span>
                </span>
              </IssueLink>
            );
          })}

          {/* Output cards */}
          {geometry.outputs.map((entry) => (
            <OutputNode
              key={`out-${entry.run.run.issue.id}`}
              output={entry.output}
              from={entry.run.run.issue}
              owner={null}
              style={{ position: "absolute", left: entry.x, top: entry.y, width: C.outputWidth, padding: "10px 12px" }}
            />
          ))}
          {geometry.outputs.length === 0 ? (
            <span className="absolute text-[13px] wu-muted" style={{ left: C.trackStart, top: cardMid(outputsLane.top) - 9 }}>
              {outputsLoading ? "Loading outputs…" : "No outputs attached yet"}
            </span>
          ) : null}

          {/* Axis */}
          <ConnectorLine x1={C.trackStart + 60} y1={geometry.axisY + 4} x2={geometry.width - C.rightPad} y2={geometry.axisY + 4} />
          {geometry.ticks.map((tick) => (
            <Fragment key={`${tick.x}-${tick.label}`}>
              <ConnectorLine x1={tick.x} y1={geometry.axisY - 4} x2={tick.x} y2={geometry.axisY + 12} />
              <span
                className="absolute text-center text-xs font-medium wu-text-2"
                style={{ left: tick.x - 40, top: geometry.axisY + 20, width: 80 }}
              >
                {tick.label}
              </span>
            </Fragment>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="wu-stat"><b>{formatTimelineSpan(stats.spanMs)}</b><span>From first run to latest output</span></div>
        {leadLane ? <div className="wu-stat"><b>{stats.handoffs}</b><span>Handoffs from {owner}</span></div> : null}
        <div className="wu-stat">
          <b>{stats.failedRuns}</b>
          <span>
            {stats.failedRuns === 0
              ? "Failed runs"
              : stats.recoveredBy
                ? `Failed runs, recovered by ${issueIdText(stats.recoveredBy)}`
                : "Failed runs, not recovered yet"}
          </span>
        </div>
        <div className="wu-stat"><b>{stats.agents}</b><span>{stats.agents === 1 ? "Agent involved" : "Agents involved"}</span></div>
        <div className="wu-stat">
          <b>{outputsLoading ? "…" : stats.outputs}</b>
          <span>{geometry.final.open ? `Outputs back with ${owner}` : "Outputs delivered"}</span>
        </div>
      </div>
    </div>
  );
}
