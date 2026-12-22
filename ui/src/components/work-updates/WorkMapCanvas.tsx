import { Fragment, useMemo, type CSSProperties, type ReactNode } from "react";
import type { Issue, WorkMap, WorkMapEdge, WorkMapLane, WorkMapNode } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { cn } from "../../lib/utils";
import { WORK_MAP_GEOMETRY, layoutWorkMap, type PlacedNode } from "../../lib/work-map-layout";
import { relativeDayLabel } from "../../lib/work-updates-timeline";
import { Avatar, DocIcon, IssueLink, LinkIcon } from "./primitives";

/**
 * Draws a work map — agent-built or auto-drawn — as the left-to-right agent map or the
 * lane-per-actor timeline. Styling follows the Work Updates design.
 */

const EDGE_STYLE: Record<WorkMapEdge["kind"], { stroke: string; dash?: string; width?: number }> = {
  flow: { stroke: "var(--wu-arrow)" },
  creates: { stroke: "var(--wu-text-2)", width: 1.75 },
  uses: { stroke: "var(--wu-arrow)", dash: "2 5" },
  produces: { stroke: "var(--wu-done-line)", width: 1.75 },
  writes: { stroke: "var(--wu-lead-line)", width: 1.75 },
  retry: { stroke: "var(--wu-bar-red)", dash: "6 6" },
  returns: { stroke: "var(--wu-arrow)", dash: "4 4" },
};

const NODE_EYEBROW: Record<WorkMapNode["kind"], string> = {
  trigger: "Trigger",
  task: "Task",
  skill: "Skill",
  step: "Step",
  decision: "Decision",
  output: "Output",
  handoff: "Handoff",
  publish: "Writes",
  blocked: "Blocked",
  result: "Result",
};

function nodeClass(node: WorkMapNode) {
  if (node.status === "failed" || node.kind === "blocked") return "wu-node-failed";
  switch (node.kind) {
    case "trigger":
      return "wu-node-trigger";
    case "skill":
      return "wu-node-skill";
    case "step":
      return "wu-node-step";
    case "decision":
      return "wu-node-lead";
    case "handoff":
    case "publish":
      return "wu-node-handoff";
    case "result":
      return node.status === "running" || node.status === "waiting" ? "wu-node-open" : "wu-node-done-fill";
    case "output":
      return "";
    default:
      return node.status === "done" ? "wu-node-done" : node.status === "running" || node.status === "waiting" ? "wu-node-open" : "";
  }
}

const STATUS_WORD: Record<NonNullable<WorkMapNode["status"]>, string> = {
  done: "done",
  failed: "failed",
  running: "running",
  waiting: "waiting",
  skipped: "skipped",
};

function NodeIcon({ node }: { node: WorkMapNode }) {
  if (node.kind === "output") return node.ref && /^https?:/.test(node.ref) ? <LinkIcon /> : <DocIcon />;
  if (node.kind === "skill") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="wu-text-2" style={{ flex: "none" }}>
        <path d="M12 2l2.6 6.4L21 9l-5 4.4L17.4 20 12 16.6 6.6 20 8 13.4 3 9l6.4-.6z" />
      </svg>
    );
  }
  if (node.kind === "trigger") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="wu-text-2" style={{ flex: "none" }}>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    );
  }
  return null;
}

function NodeCard({
  placed,
  issueLinkState,
  issueById,
}: {
  placed: PlacedNode;
  issueLinkState: unknown;
  issueById: ReadonlyMap<string, Issue>;
}) {
  const { node } = placed;
  const linked = node.issueId ? issueById.get(node.issueId) ?? null : null;
  const style: CSSProperties = {
    position: "absolute",
    left: placed.x,
    top: placed.y,
    width: placed.width,
    height: placed.height,
    padding: "9px 12px",
    overflow: "hidden",
    flexDirection: "column",
    gap: 2,
  };
  const body: ReactNode = (
    <>
      <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[.06em] wu-muted">
        <NodeIcon node={node} />
        {NODE_EYEBROW[node.kind]}
        {node.issueIdentifier ? <span className="wu-id ml-auto normal-case tracking-normal">{node.issueIdentifier}</span> : null}
      </span>
      <b className="line-clamp-2 text-[13px] leading-[17px]" title={node.title}>{node.title}</b>
      {node.items && node.items.length > 0 ? (
        <span className="flex flex-wrap gap-1">
          {node.items.slice(0, 4).map((item) => (
            <span key={item} className="wu-chip wu-chip-violet" style={{ padding: "0 6px", fontSize: 11, lineHeight: "16px" }}>{item}</span>
          ))}
          {node.items.length > 4 ? <span className="text-[11px] wu-muted">+{node.items.length - 4}</span> : null}
        </span>
      ) : (
        <span className="truncate text-xs wu-muted" title={node.detail}>
          {[node.status ? STATUS_WORD[node.status] : null, node.detail].filter(Boolean).join(" · ")}
        </span>
      )}
    </>
  );
  const className = cn("wu-node hover:shadow-sm", nodeClass(node));
  if (linked) {
    return (
      <IssueLink issue={linked} issueLinkState={issueLinkState} className={className} style={style}>
        {body}
      </IssueLink>
    );
  }
  if (node.issueIdentifier) {
    return (
      <Link to={`/issues/${node.issueIdentifier}`} className={cn(className, "wu-plain")} style={style}>
        {body}
      </Link>
    );
  }
  return <div className={className} style={style}>{body}</div>;
}

function LaneLabel({ lane, top, height }: { lane: WorkMapLane; top: number; height: number }) {
  const icon = lane.kind === "agent" || lane.kind === "human"
    ? <Avatar name={lane.label} colorKey={lane.agentId ?? lane.id} />
    : lane.kind === "registry" || lane.kind === "system"
      ? <DocIcon />
      : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="wu-text-2" style={{ flex: "none" }}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
  return (
    <div className="absolute flex items-center gap-2.5 text-[13px]" style={{ left: 16, top: top + height / 2 - 18, width: WORK_MAP_GEOMETRY.laneLabelWidth - 24 }}>
      {icon}
      <span className="flex min-w-0 flex-col">
        <b className="truncate font-semibold" title={lane.label}>{lane.label}</b>
        <span className="truncate text-xs wu-muted">
          {[lane.subtitle, lane.issueIdentifier].filter(Boolean).join(" · ") || lane.kind}
        </span>
      </span>
    </div>
  );
}

export function WorkMapCanvas({
  map,
  mode,
  issueLinkState,
  issueById,
}: {
  map: WorkMap;
  mode: "map" | "timeline";
  issueLinkState: unknown;
  issueById: ReadonlyMap<string, Issue>;
}) {
  const layout = useMemo(() => layoutWorkMap(map, mode), [map, mode]);
  const laneById = new Map(map.lanes.map((lane) => [lane.id, lane]));
  const now = Date.now();

  // Timeline axis: earliest dated node in each column.
  const axis = useMemo(() => {
    if (mode !== "timeline") return [];
    const byColumn = new Map<number, number>();
    for (const placed of layout.nodes) {
      const at = placed.node.at ? Date.parse(placed.node.at) : Number.NaN;
      if (Number.isNaN(at)) continue;
      byColumn.set(placed.column, Math.min(byColumn.get(placed.column) ?? at, at));
    }
    const ticks: Array<{ x: number; label: string; base: string }> = [];
    const times = [...byColumn.values()];
    // Work that happened within a day and a half reads better as clock times.
    const short = times.length > 0 && Math.max(...times) - Math.min(...times) < 36 * 60 * 60 * 1000;
    const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    [...byColumn.entries()].sort((a, b) => a[0] - b[0]).forEach(([column, at], index) => {
      const base = short ? clock(at) : relativeDayLabel(at, now);
      if (ticks[ticks.length - 1]?.base === base) return;
      const label = short && index === 0
        ? `${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${base}`
        : base;
      ticks.push({ x: layout.columnX[column]! + WORK_MAP_GEOMETRY.nodeWidth / 2, label, base });
    });
    return ticks;
  }, [layout, mode, now]);
  const axisHeight = axis.length > 0 ? 44 : 0;

  return (
    <div className="overflow-x-auto pb-2">
      <div className="relative" style={{ width: layout.width, height: layout.height + axisHeight }}>
        {layout.lanes.map((lane, index) => (
          <Fragment key={lane.id}>
            <div
              aria-hidden="true"
              className="absolute left-0 right-0"
              style={{
                top: lane.top,
                height: lane.height,
                borderRadius: 16,
                background: index % 2 === 0 ? "var(--wu-surface)" : "var(--wu-subtle)",
              }}
            />
            {laneById.get(lane.id) ? <LaneLabel lane={laneById.get(lane.id)!} top={lane.top} height={lane.height} /> : null}
          </Fragment>
        ))}

        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}
        >
          <defs>
            {Object.entries(EDGE_STYLE).map(([kind, style]) => (
              <marker key={kind} id={`wu-head-${kind}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" style={{ fill: style.stroke }} />
              </marker>
            ))}
          </defs>
          {layout.edges.map((placed, index) => {
            const style = EDGE_STYLE[placed.edge.kind];
            return (
              <path
                key={`${placed.edge.from}-${placed.edge.to}-${index}`}
                d={placed.path}
                fill="none"
                style={{ stroke: style.stroke }}
                strokeWidth={style.width ?? 1.5}
                strokeDasharray={style.dash}
                markerEnd={placed.edge.kind === "uses" ? undefined : `url(#wu-head-${placed.edge.kind})`}
              />
            );
          })}
        </svg>
        {layout.edges.map((placed, index) =>
          placed.edge.label ? (
            <span
              key={`label-${index}`}
              className={cn("absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1 text-[11px]", placed.edge.kind === "retry" ? "wu-retry-label" : "wu-muted")}
              style={{ left: placed.labelX, top: placed.labelY, background: "var(--wu-bg)" }}
            >
              {placed.edge.label}
            </span>
          ) : null,
        )}

        {layout.nodes.map((placed) => (
          <NodeCard key={placed.node.id} placed={placed} issueLinkState={issueLinkState} issueById={issueById} />
        ))}

        {axis.length > 0 ? (
          <div className="absolute left-0 right-0" style={{ top: layout.height + 4, height: axisHeight }}>
            <div className="absolute" style={{ left: WORK_MAP_GEOMETRY.laneLabelWidth, right: 0, top: 8, borderTop: "2px solid var(--wu-arrow)" }} />
            {axis.map((tick) => (
              <Fragment key={`${tick.x}-${tick.label}`}>
                <div className="absolute" style={{ left: tick.x - 1, top: 2, width: 2, height: 14, background: "var(--wu-arrow)" }} />
                <span className="absolute -translate-x-1/2 text-xs font-medium wu-text-2" style={{ left: tick.x, top: 20 }}>{tick.label}</span>
              </Fragment>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function WorkMapLegend() {
  const item = (swatch: ReactNode, label: string) => (
    <span className="inline-flex items-center gap-2">{swatch}{label}</span>
  );
  const line = (kind: WorkMapEdge["kind"]) => (
    <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
      <path d="M1 5h24" fill="none" style={{ stroke: EDGE_STYLE[kind].stroke }} strokeWidth="2" strokeDasharray={EDGE_STYLE[kind].dash} />
    </svg>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] wu-text-2">
      {item(line("creates"), "Creates / hands off")}
      {item(line("uses"), "Uses skill")}
      {item(line("produces"), "Produces")}
      {item(line("writes"), "Writes into")}
      {item(line("retry"), "Retry")}
      <span className="wu-muted sm:ml-auto">Select a card to open its task</span>
    </div>
  );
}
