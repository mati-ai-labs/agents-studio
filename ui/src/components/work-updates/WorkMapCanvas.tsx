import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { Issue, WorkMap, WorkMapEdge, WorkMapLane, WorkMapNode } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { cn } from "../../lib/utils";
import { WORK_MAP_GEOMETRY, layoutWorkMap, type PlacedEdge, type PlacedNode } from "../../lib/work-map-layout";
import { relativeDayLabel } from "../../lib/work-updates-timeline";
import { Avatar, IssueLink } from "./primitives";

/**
 * Interactive canvas for a work map: opens fitted to the screen, zooms (buttons,
 * ⌘/Ctrl + scroll, pinch) and pans (drag, scroll). Hovering a card or a connector
 * lights up its path and dims the rest; clicking a card opens its full details.
 */

const EDGE_STYLE: Record<WorkMapEdge["kind"], { stroke: string; dash?: string; label: string }> = {
  flow: { stroke: "var(--wu-edge-flow)", label: "then" },
  creates: { stroke: "var(--wu-edge-creates)", label: "creates" },
  uses: { stroke: "var(--wu-edge-uses)", dash: "3 5", label: "uses" },
  produces: { stroke: "var(--wu-edge-produces)", label: "produces" },
  writes: { stroke: "var(--wu-edge-writes)", label: "writes into" },
  retry: { stroke: "var(--wu-edge-retry)", dash: "7 6", label: "retry" },
  returns: { stroke: "var(--wu-edge-flow)", dash: "4 4", label: "returns to" },
};

const KIND_META: Record<WorkMapNode["kind"], { label: string; tone: string; icon: ReactNode }> = {
  trigger: { label: "Trigger", tone: "amber", icon: <path d="M13 2 4 14h7l-1 8 9-12h-7z" /> },
  task: { label: "Task", tone: "slate", icon: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8.5 12 2.5 2.5 4.5-5" /></> },
  skill: { label: "Skill", tone: "sky", icon: <path d="m12 3 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z" /> },
  step: { label: "Step", tone: "slate", icon: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 2" /></> },
  decision: { label: "Decision", tone: "violet", icon: <path d="M12 3 21 12 12 21 3 12z" /> },
  output: { label: "Output", tone: "green", icon: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /></> },
  handoff: { label: "Handoff", tone: "violet", icon: <path d="M5 12h14M13 6l6 6-6 6" /> },
  publish: { label: "Writes", tone: "violet", icon: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></> },
  blocked: { label: "Blocked", tone: "red", icon: <><circle cx="12" cy="12" r="9" /><path d="m5.6 5.6 12.8 12.8" /></> },
  result: { label: "Result", tone: "green", icon: <path d="M20 6 9 17l-5-5" /> },
};

const STATUS_META: Record<NonNullable<WorkMapNode["status"]>, { label: string; color: string }> = {
  done: { label: "Done", color: "var(--wu-bar-green)" },
  failed: { label: "Failed", color: "var(--wu-bar-red)" },
  running: { label: "Running", color: "var(--wu-bar-violet)" },
  waiting: { label: "Waiting", color: "var(--wu-bar-amber)" },
  skipped: { label: "Skipped", color: "var(--wu-bar-gray)" },
};

const MIN_ZOOM = 0.25;
const READABLE_ZOOM = 0.62;
const MAX_ZOOM = 2;

function KindIcon({ kind, size = 14 }: { kind: WorkMapNode["kind"]; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>
      {KIND_META[kind].icon}
    </svg>
  );
}

function formatAt(value: string | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

interface ViewState {
  zoom: number;
  x: number;
  y: number;
}

export function WorkMapCanvas({
  map,
  mode,
  issueLinkState,
  issueById,
  className,
}: {
  map: WorkMap;
  mode: "map" | "timeline";
  issueLinkState: unknown;
  issueById: ReadonlyMap<string, Issue>;
  className?: string;
}) {
  const layout = useMemo(() => layoutWorkMap(map, mode), [map, mode]);
  const nodeById = useMemo(() => new Map(map.nodes.map((node) => [node.id, node])), [map.nodes]);
  const laneById = useMemo(() => new Map(map.lanes.map((lane) => [lane.id, lane])), [map.lanes]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ViewState>({ zoom: 1, x: 0, y: 0 });
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const now = Date.now();

  // Axis for the timeline: earliest dated card per column, as clock times for short runs.
  const axis = useMemo(() => {
    if (mode !== "timeline") return [] as Array<{ x: number; label: string }>;
    const byColumn = new Map<number, number>();
    for (const placed of layout.nodes) {
      const at = placed.node.at ? Date.parse(placed.node.at) : Number.NaN;
      if (Number.isNaN(at)) continue;
      byColumn.set(placed.column, Math.min(byColumn.get(placed.column) ?? at, at));
    }
    const times = [...byColumn.values()];
    const short = times.length > 0 && Math.max(...times) - Math.min(...times) < 36 * 60 * 60 * 1000;
    const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const ticks: Array<{ x: number; label: string; base: string }> = [];
    let latest = Number.NEGATIVE_INFINITY;
    [...byColumn.entries()].sort((a, b) => a[0] - b[0]).forEach(([column, at], index) => {
      // Time only moves forward along the axis; skip a step stamped earlier than one before it.
      if (at < latest) return;
      latest = at;
      const base = short ? clock(at) : relativeDayLabel(at, now);
      if (ticks[ticks.length - 1]?.base === base) return;
      const label = short && index === 0 ? `${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${base}` : base;
      ticks.push({ x: layout.columnX[column]! + WORK_MAP_GEOMETRY.nodeWidth / 2, label, base });
    });
    return ticks;
  }, [layout, mode, now]);
  const axisHeight = axis.length > 0 ? 48 : 0;
  const contentWidth = layout.width;
  const contentHeight = layout.height + axisHeight;

  /**
   * "all": everything on screen. "readable": the same, unless that would shrink text
   * below ~62% — then fit the width at a readable zoom and start at the top.
   */
  const fit = useCallback((how: "all" | "readable" = "all") => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const { clientWidth, clientHeight } = viewport;
    if (!clientWidth || !clientHeight) return;
    const allFit = Math.min(1, (clientWidth - 32) / contentWidth, (clientHeight - 32) / contentHeight);
    // Too small to read when everything fits? Open at a readable zoom from the start
    // (top-left) and let people pan; "Fit to screen" still shows it all.
    const zoom = clampZoom(how === "all" || allFit >= READABLE_ZOOM ? allFit : READABLE_ZOOM);
    const fitsVertically = contentHeight * zoom <= clientHeight - 32;
    const fitsHorizontally = contentWidth * zoom <= clientWidth - 32;
    setView({
      zoom,
      x: fitsHorizontally ? (clientWidth - contentWidth * zoom) / 2 : 16,
      y: fitsVertically ? (clientHeight - contentHeight * zoom) / 2 : 16,
    });
  }, [contentHeight, contentWidth]);

  useLayoutEffect(() => {
    fit("readable");
  }, [fit, mode]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fit("readable"));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [fit]);

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const px = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const py = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    setView((current) => {
      const zoom = clampZoom(current.zoom * factor);
      const scale = zoom / current.zoom;
      return { zoom, x: px - (px - current.x) * scale, y: py - (py - current.y) * scale };
    });
  }, []);

  // Wheel: ⌘/Ctrl or pinch zooms around the cursor; plain scroll pans.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        zoomAt(Math.exp(-event.deltaY * 0.0025), event.clientX, event.clientY);
      } else {
        setView((current) => ({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY }));
      }
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // What lights up: the hovered (or selected) card and everything one hop away, or the hovered connector.
  const focus = useMemo(() => {
    if (hoverEdge !== null) {
      const edge = layout.edges[hoverEdge]?.edge;
      return edge ? { nodes: new Set([edge.from, edge.to]), edges: new Set([hoverEdge]) } : null;
    }
    const anchor = hoverNode ?? selected;
    if (!anchor) return null;
    const nodes = new Set([anchor]);
    const edges = new Set<number>();
    layout.edges.forEach((placed, index) => {
      if (placed.edge.from === anchor || placed.edge.to === anchor) {
        edges.add(index);
        nodes.add(placed.edge.from);
        nodes.add(placed.edge.to);
      }
    });
    return { nodes, edges };
  }, [hoverEdge, hoverNode, layout.edges, selected]);

  const selectedNode = selected ? nodeById.get(selected) ?? null : null;

  return (
    <div className={cn("wu-canvas relative flex min-h-[420px] flex-col overflow-hidden rounded-2xl", className)}>
      <div
        ref={viewportRef}
        className="relative flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
        onScroll={(event) => {
          // Focus or scrollIntoView can scroll an overflow-hidden box; panning is ours.
          event.currentTarget.scrollTop = 0;
          event.currentTarget.scrollLeft = 0;
        }}
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("[data-wm-node],[data-wm-ui]")) return;
          drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
          (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) start.moved = true;
          setView((current) => ({ ...current, x: start.vx + dx, y: start.vy + dy }));
        }}
        onPointerUp={() => {
          if (drag.current && !drag.current.moved) setSelected(null);
          drag.current = null;
        }}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ width: contentWidth, height: contentHeight, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        >
          {layout.lanes.map((lane, index) => {
            const meta = laneById.get(lane.id);
            return (
              <Fragment key={lane.id}>
                <div aria-hidden="true" className={cn("wu-lane absolute left-0 right-0", index % 2 === 1 && "wu-lane-alt")} style={{ top: lane.top, height: lane.height }} />
                {meta ? <LaneLabel lane={meta} top={lane.top} height={lane.height} /> : null}
              </Fragment>
            );
          })}

          <svg aria-hidden="true" width={contentWidth} height={layout.height} className="absolute left-0 top-0 overflow-visible">
            <defs>
              {Object.entries(EDGE_STYLE).map(([kind, style]) => (
                <marker key={kind} id={`wm-head-${kind}`} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M1 1.5 L10.5 6 L1 10.5 Z" style={{ fill: style.stroke }} />
                </marker>
              ))}
            </defs>
            {layout.edges.map((placed, index) => (
              <EdgePath
                key={`${placed.edge.from}-${placed.edge.to}-${index}`}
                placed={placed}
                state={!focus ? "idle" : focus.edges.has(index) ? "lit" : "dim"}
                onHover={(on) => setHoverEdge(on ? index : null)}
              />
            ))}
          </svg>

          {layout.edges.map((placed, index) => {
            const lit = focus?.edges.has(index);
            const label = placed.edge.label ?? (lit ? EDGE_STYLE[placed.edge.kind].label : null);
            if (!label || (focus && !lit)) return null;
            return (
              <span
                key={`label-${index}`}
                className={cn("wu-edge-label absolute -translate-x-1/2 -translate-y-1/2", placed.edge.kind === "retry" && "wu-edge-label-retry", lit && "wu-edge-label-lit")}
                style={{ left: placed.labelX, top: placed.labelY }}
              >
                {label}
              </span>
            );
          })}

          {layout.nodes.map((placed) => (
            <NodeCard
              key={placed.node.id}
              placed={placed}
              state={!focus ? "idle" : focus.nodes.has(placed.node.id) ? "lit" : "dim"}
              selected={selected === placed.node.id}
              onHover={(on) => setHoverNode(on ? placed.node.id : null)}
              onSelect={() => setSelected((current) => (current === placed.node.id ? null : placed.node.id))}
            />
          ))}

          {axis.length > 0 ? (
            <div className="absolute left-0 right-0" style={{ top: layout.height + 6, height: axisHeight }}>
              <div className="absolute" style={{ left: WORK_MAP_GEOMETRY.laneLabelWidth, right: 24, top: 9, borderTop: "1.5px solid var(--wu-border-strong)" }} />
              {axis.map((tick) => (
                <Fragment key={`${tick.x}-${tick.label}`}>
                  <div className="absolute rounded-full" style={{ left: tick.x - 4, top: 5, width: 8, height: 8, background: "var(--wu-surface)", border: "2px solid var(--wu-arrow)" }} />
                  <span className="absolute -translate-x-1/2 whitespace-nowrap text-xs font-medium wu-text-2" style={{ left: tick.x, top: 22 }}>{tick.label}</span>
                </Fragment>
              ))}
            </div>
          ) : null}
        </div>

      </div>

      <div data-wm-ui className="wu-canvas-controls absolute bottom-3 left-3 flex items-center gap-0.5 p-1" role="toolbar" aria-label="Zoom">
          <ControlButton label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
            <path d="M5 12h14" />
          </ControlButton>
          <button type="button" className="min-w-[52px] rounded-md px-1.5 text-xs font-semibold tabular-nums wu-text-2 hover:bg-[var(--wu-subtle)]" style={{ height: 30 }} onClick={() => zoomAt(1 / view.zoom)} title="Actual size">
            {Math.round(view.zoom * 100)}%
          </button>
          <ControlButton label="Zoom in" onClick={() => zoomAt(1.2)}>
            <path d="M12 5v14M5 12h14" />
          </ControlButton>
          <span className="mx-1 h-5 w-px" style={{ background: "var(--wu-border)" }} />
          <ControlButton label="Fit to screen" onClick={() => fit("all")}>
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </ControlButton>
        </div>
        <div data-wm-ui className="pointer-events-none absolute bottom-4 right-4 hidden text-[11px] wu-muted sm:block">
          Drag to pan · ⌘/Ctrl + scroll to zoom · click a card for details
        </div>
      {selectedNode ? (
        <NodeDetails
          node={selectedNode}
          lane={laneById.get(selectedNode.laneId) ?? null}
          map={map}
          nodeById={nodeById}
          issueById={issueById}
          issueLinkState={issueLinkState}
          onSelect={setSelected}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </div>
  );
}

function ControlButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="inline-flex items-center justify-center rounded-md wu-text-2 hover:bg-[var(--wu-subtle)]" style={{ width: 30, height: 30 }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{children}</svg>
    </button>
  );
}

function EdgePath({ placed, state, onHover }: { placed: PlacedEdge; state: "idle" | "lit" | "dim"; onHover: (on: boolean) => void }) {
  const style = EDGE_STYLE[placed.edge.kind];
  return (
    <g style={{ opacity: state === "dim" ? 0.12 : 1, transition: "opacity 140ms" }}>
      {state === "lit" ? <path d={placed.path} fill="none" stroke={style.stroke} strokeWidth="8" strokeOpacity="0.16" strokeLinecap="round" strokeLinejoin="round" /> : null}
      <path
        d={placed.path}
        fill="none"
        style={{ stroke: style.stroke }}
        strokeWidth={state === "lit" ? 2.5 : 1.75}
        strokeDasharray={style.dash}
        strokeLinecap="round"
        strokeLinejoin="round"
        markerEnd={`url(#wm-head-${placed.edge.kind})`}
      />
      {/* Wide invisible stroke so thin lines are easy to hover. */}
      <path
        d={placed.path}
        fill="none"
        stroke="transparent"
        strokeWidth="14"
        style={{ pointerEvents: "stroke", cursor: "pointer" }}
        onPointerEnter={() => onHover(true)}
        onPointerLeave={() => onHover(false)}
      />
    </g>
  );
}

function NodeCard({
  placed,
  state,
  selected,
  onHover,
  onSelect,
}: {
  placed: PlacedNode;
  state: "idle" | "lit" | "dim";
  selected: boolean;
  onHover: (on: boolean) => void;
  onSelect: () => void;
}) {
  const { node } = placed;
  const meta = KIND_META[node.kind];
  const status = node.status ? STATUS_META[node.status] : null;
  const subtitle = node.items && node.items.length > 0 ? null : node.detail;
  return (
    <button
      type="button"
      data-wm-node
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      title={[node.title, node.detail].filter(Boolean).join("\n")}
      className={cn(
        "wu-wm-node absolute flex flex-col text-left",
        `wu-wm-${meta.tone}`,
        node.status === "failed" && "wu-wm-failed",
        selected && "wu-wm-selected",
        state === "dim" && "wu-wm-dim",
        state === "lit" && "wu-wm-lit",
      )}
      style={{ left: placed.x, top: placed.y, width: placed.width, height: placed.height }}
    >
      <span className="flex w-full items-center gap-1.5">
        <span className={cn("wu-wm-badge", `wu-wm-badge-${meta.tone}`)}><KindIcon kind={node.kind} size={12} />{meta.label}</span>
        {node.issueIdentifier ? <span className="wu-id ml-auto truncate" style={{ fontSize: 11 }}>{node.issueIdentifier}</span> : null}
        {status ? (
          <span className={cn("inline-flex h-2 w-2 shrink-0 rounded-full", !node.issueIdentifier && "ml-auto")} style={{ background: status.color }} title={status.label} />
        ) : null}
      </span>
      {/* The title keeps its two lines; nothing below may squeeze it. */}
      <span className="wu-wm-title line-clamp-2 shrink-0">{node.title}</span>
      {node.items && node.items.length > 0 ? (
        <ItemPills items={node.items} />
      ) : subtitle ? (
        <span className="mt-auto line-clamp-1 shrink-0 text-xs wu-muted">{subtitle}</span>
      ) : null}
    </button>
  );
}

/**
 * One line of item pills: as many as fit, then "+N". The full list is in the details panel.
 */
function ItemPills({ items }: { items: string[] }) {
  const rowRef = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(items.length);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    // Measure at full count, then drop pills until the row (with its "+N") fits on one line.
    let count = items.length;
    const pills = Array.from(row.querySelectorAll<HTMLElement>("[data-pill]"));
    const available = row.clientWidth;
    const moreWidth = 34;
    let used = 0;
    for (let index = 0; index < pills.length; index += 1) {
      const width = pills[index]!.offsetWidth + 4;
      const needsMore = index < pills.length - 1;
      if (used + width + (needsMore ? moreWidth : 0) > available) {
        count = Math.max(1, index);
        break;
      }
      used += width;
    }
    setShown(count);
  }, [items]);
  return (
    <span ref={rowRef} className="relative mt-auto flex min-w-0 shrink-0 flex-nowrap items-center gap-1 overflow-hidden">
      {items.map((item, index) => (
        <span key={item} data-pill className="wu-wm-pill max-w-full shrink-0 truncate" style={index < shown ? undefined : { position: "absolute", visibility: "hidden", pointerEvents: "none" }} title={item}>
          {item}
        </span>
      ))}
      {shown < items.length ? <span className="wu-wm-pill shrink-0">+{items.length - shown}</span> : null}
    </span>
  );
}

function LaneLabel({ lane, top, height }: { lane: WorkMapLane; top: number; height: number }) {
  const isActor = lane.kind === "agent" || lane.kind === "human";
  return (
    <div className="absolute flex items-center gap-2.5" style={{ left: 18, top: top + height / 2 - 20, width: WORK_MAP_GEOMETRY.laneLabelWidth - 30 }} title={lane.label}>
      {isActor ? (
        <Avatar name={lane.label} colorKey={lane.agentId ?? lane.id} />
      ) : (
        <span className="wu-av" style={{ background: "var(--wu-subtle)", color: "var(--wu-text-2)" }}>
          <KindIcon kind={lane.kind === "routine" ? "trigger" : lane.kind === "registry" ? "output" : "step"} size={13} />
        </span>
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <b className="line-clamp-2 text-[13px] font-semibold">{lane.label}</b>
        <span className="truncate text-[11px] wu-muted">{[lane.subtitle, lane.issueIdentifier].filter(Boolean).join(" · ") || lane.kind}</span>
      </span>
    </div>
  );
}

function NodeDetails({
  node,
  lane,
  map,
  nodeById,
  issueById,
  issueLinkState,
  onSelect,
  onClose,
}: {
  node: WorkMapNode;
  lane: WorkMapLane | null;
  map: WorkMap;
  nodeById: Map<string, WorkMapNode>;
  issueById: ReadonlyMap<string, Issue>;
  issueLinkState: unknown;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const meta = KIND_META[node.kind];
  const status = node.status ? STATUS_META[node.status] : null;
  const incoming = map.edges.filter((edge) => edge.to === node.id);
  const outgoing = map.edges.filter((edge) => edge.from === node.id);
  const issue = node.issueId ? issueById.get(node.issueId) ?? null : null;
  const when = [formatAt(node.at), formatAt(node.endAt)].filter(Boolean).join(" → ");
  const primaryIdentifier = node.issueIdentifier?.split(" ")[0] ?? null;

  const relation = (edge: WorkMapEdge, direction: "in" | "out") => {
    const other = nodeById.get(direction === "in" ? edge.from : edge.to);
    if (!other) return null;
    return (
      <button
        key={`${direction}-${edge.from}-${edge.to}`}
        type="button"
        onClick={() => onSelect(other.id)}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-[var(--wu-subtle)]"
      >
        <span className="h-0.5 w-4 shrink-0 rounded" style={{ background: EDGE_STYLE[edge.kind].stroke }} />
        <span className="shrink-0 text-xs wu-muted">{direction === "in" ? `${EDGE_STYLE[edge.kind].label} from` : EDGE_STYLE[edge.kind].label}</span>
        <span className="min-w-0 truncate font-medium">{other.title}</span>
      </button>
    );
  };

  const openLink = (style?: CSSProperties) =>
    issue ? (
      <IssueLink issue={issue} issueLinkState={issueLinkState} className="wu-btn wu-btn-dark wu-btn-sm" style={style}>Open {primaryIdentifier ?? "task"}</IssueLink>
    ) : primaryIdentifier ? (
      <Link to={`/issues/${primaryIdentifier}`} className="wu-btn wu-btn-dark wu-btn-sm wu-plain" style={style}>Open {primaryIdentifier}</Link>
    ) : null;

  return (
    <aside data-wm-ui className="wu-wm-details absolute bottom-3 right-3 top-3 flex w-[340px] max-w-[calc(100%-24px)] flex-col overflow-hidden" aria-label="Card details">
      <div className="flex items-start gap-2 px-4 pb-3 pt-4" style={{ borderBottom: "1px solid var(--wu-border)" }}>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn("wu-wm-badge", `wu-wm-badge-${meta.tone}`)}><KindIcon kind={node.kind} size={12} />{meta.label}</span>
            {status ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium wu-text-2">
                <span className="h-2 w-2 rounded-full" style={{ background: status.color }} />{status.label}
              </span>
            ) : null}
            {node.issueIdentifier ? <span className="wu-id">{node.issueIdentifier}</span> : null}
          </span>
          <h3 className="m-0 text-[15px] font-semibold leading-snug">{node.title}</h3>
        </div>
        <button type="button" onClick={onClose} aria-label="Close details" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg wu-muted hover:bg-[var(--wu-subtle)]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3 text-[13px]">
        {node.detail ? <p className="m-0 leading-relaxed wu-text-2">{node.detail}</p> : null}
        {node.items && node.items.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">{node.items.map((item) => <span key={item} className="wu-wm-pill">{item}</span>)}</div>
        ) : null}
        <dl className="m-0 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5">
          {lane ? (<><dt className="wu-muted">Who / where</dt><dd className="m-0">{lane.label}</dd></>) : null}
          {when ? (<><dt className="wu-muted">When</dt><dd className="m-0">{when}</dd></>) : null}
          {node.ref ? (<><dt className="wu-muted">Reference</dt><dd className="m-0 break-all font-mono text-xs">{node.ref}</dd></>) : null}
          {node.runId ? (<><dt className="wu-muted">Run</dt><dd className="m-0 truncate font-mono text-xs">{node.runId}</dd></>) : null}
        </dl>
        {incoming.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider wu-muted">Came from</span>
            {incoming.map((edge) => relation(edge, "in"))}
          </div>
        ) : null}
        {outgoing.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider wu-muted">Led to</span>
            {outgoing.map((edge) => relation(edge, "out"))}
          </div>
        ) : null}
      </div>
      {issue || primaryIdentifier ? (
        <div className="px-4 py-3" style={{ borderTop: "1px solid var(--wu-border)" }}>{openLink()}</div>
      ) : null}
    </aside>
  );
}

export function WorkMapLegend() {
  const kinds: WorkMapEdge["kind"][] = ["creates", "uses", "produces", "writes", "retry"];
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] wu-text-2">
      {kinds.map((kind) => (
        <span key={kind} className="inline-flex items-center gap-2">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
            <path d="M1 5h18" fill="none" style={{ stroke: EDGE_STYLE[kind].stroke }} strokeWidth="2" strokeDasharray={EDGE_STYLE[kind].dash} strokeLinecap="round" />
            <path d="M18 1.5 25 5 18 8.5z" style={{ fill: EDGE_STYLE[kind].stroke }} />
          </svg>
          {EDGE_STYLE[kind].label[0]!.toUpperCase() + EDGE_STYLE[kind].label.slice(1)}
        </span>
      ))}
      <span className="wu-muted sm:ml-auto">Hover a card or line to trace it</span>
    </div>
  );
}
