import type { WorkMap, WorkMapEdge, WorkMapNode } from "@paperclipai/shared";

/**
 * Lays out a work map two ways from the same graph:
 *
 * - "map": a left-to-right flow. Columns are steps (longest path from where the work
 *   started); a skill a task used or an output it produced stacks under the task.
 * - "timeline": top to bottom. Each lane (routine, agent, registry…) is a column with
 *   its name on top, and time runs down: every step sits a row below the one before.
 */

export const WORK_MAP_GEOMETRY = {
  nodeWidth: 224,
  nodeHeight: 104,
  colGap: 64,
  rowGap: 26,
  /** Timeline: room on the left for lane labels. */
  laneLabelWidth: 200,
  lanePadding: 18,
  /** Timeline lanes stack tighter than the map so more lanes fit on screen. */
  laneRowGap: 14,
  laneGap: 12,
  pad: 24,
  /** Vertical timeline: space between rows (steps), lane header, time axis. */
  timelineRowGap: 52,
  laneHeaderHeight: 64,
  axisWidth: 112,
} as const;

export interface PlacedNode {
  node: WorkMapNode;
  column: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedEdge {
  edge: WorkMapEdge;
  path: string;
  /** Where the label sits. */
  labelX: number;
  labelY: number;
}

export interface PlacedLane {
  id: string;
  left: number;
  width: number;
  top: number;
  height: number;
}

export interface WorkMapLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  lanes: PlacedLane[];
  /** Map: x of each column's left edge. */
  columnX: number[];
  /** Timeline: y of each row's top edge, for the time axis. */
  rowY: number[];
}

/** Edges that point back in time don't decide columns. */
const BACKWARD_KINDS = new Set(["returns"]);
/**
 * A skill a task used, or an output it produced, sits in the task's own column
 * (stacked under it) rather than a column of its own.
 */
const ATTACHED_KINDS = new Set(["uses", "produces"]);

/**
 * Column (map) or row (timeline) = longest forward path from a source; ties keep the
 * order the builder wrote. In the map, skills and outputs share their task's step; in
 * the timeline they come a step later, since time runs down.
 */
export function assignColumns(
  map: Pick<WorkMap, "nodes" | "edges">,
  { attachedStep = 0 }: { attachedStep?: number } = {},
): Map<string, number> {
  const order = new Map(map.nodes.map((node, index) => [node.id, index]));
  const incoming = new Map<string, Array<{ from: string; step: number }>>();
  for (const edge of map.edges) {
    if (BACKWARD_KINDS.has(edge.kind)) continue;
    if (!order.has(edge.from) || !order.has(edge.to)) continue;
    // Ignore edges the builder wrote "backwards" in node order; they'd make cycles.
    if (order.get(edge.from)! >= order.get(edge.to)!) continue;
    const step = ATTACHED_KINDS.has(edge.kind) ? attachedStep : 1;
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), { from: edge.from, step }]);
  }
  const column = new Map<string, number>();
  for (const node of map.nodes) {
    const parents = incoming.get(node.id) ?? [];
    column.set(node.id, parents.length === 0 ? 0 : Math.max(...parents.map((parent) => (column.get(parent.from) ?? 0) + parent.step)));
  }
  return column;
}

/** Orthogonal polyline with rounded corners. */
function roundedPath(points: Array<[number, number]>, radius = 10): string {
  const clean = points.filter((point, index) => index === 0 || point[0] !== points[index - 1]![0] || point[1] !== points[index - 1]![1]);
  if (clean.length < 2) return "";
  let d = `M ${clean[0]![0]} ${clean[0]![1]}`;
  for (let index = 1; index < clean.length - 1; index += 1) {
    const [px, py] = clean[index - 1]!;
    const [cx, cy] = clean[index]!;
    const [nx, ny] = clean[index + 1]!;
    const inLength = Math.hypot(cx - px, cy - py);
    const outLength = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    const ax = cx - ((cx - px) / (inLength || 1)) * r;
    const ay = cy - ((cy - py) / (inLength || 1)) * r;
    const bx = cx + ((nx - cx) / (outLength || 1)) * r;
    const by = cy + ((ny - cy) / (outLength || 1)) * r;
    d += ` L ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`;
  }
  const last = clean[clean.length - 1]!;
  return `${d} L ${last[0]} ${last[1]}`;
}

interface RouteContext {
  /** y of the free channel above every card, for edges that skip columns. */
  overheadY: number;
}

function edgePath(from: PlacedNode, to: PlacedNode, kind: WorkMapEdge["kind"], context: RouteContext) {
  const G = WORK_MAP_GEOMETRY;
  if (to.column > from.column) {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    const half = G.colGap / 2;
    if (to.column === from.column + 1) {
      // Neighbouring columns: step through the gap between them.
      const midX = x1 + half;
      return { path: roundedPath([[x1, y1], [midX, y1], [midX, y2], [x2, y2]]), labelX: midX, labelY: (y1 + y2) / 2 };
    }
    // Skipping columns: leave through our gap, travel in a free channel, drop in through the target's gap.
    const channelY = context.overheadY;
    const outX = x1 + half;
    const inX = x2 - half;
    return {
      path: roundedPath([[x1, y1], [outX, y1], [outX, channelY], [inX, channelY], [inX, y2], [x2, y2]]),
      labelX: (outX + inX) / 2,
      labelY: channelY,
    };
  }
  if (to.column === from.column) {
    // Same column (a skill used, an output produced): a bracket on the left.
    const x = from.x;
    const y1 = from.y + from.height / 2;
    const y2 = to.y + to.height / 2;
    const reach = x - 16;
    return { path: roundedPath([[x, y1], [reach, y1], [reach, y2], [x, y2]], 8), labelX: reach, labelY: (y1 + y2) / 2 };
  }
  // Pointing back (e.g. "returns"): run under both cards.
  const x1 = from.x + from.width / 2;
  const y1 = from.y + from.height;
  const x2 = to.x + to.width / 2;
  const y2 = to.y + to.height;
  const dip = Math.max(y1, y2) + G.rowGap / 2 + (kind === "returns" ? 4 : 0);
  return { path: roundedPath([[x1, y1], [x1, dip], [x2, dip], [x2, y2]]), labelX: (x1 + x2) / 2, labelY: dip };
}

/** Timeline edges run downward: out of a card's bottom, into the next card's top. */
function verticalEdgePath(from: PlacedNode, to: PlacedNode, laneLeft: Map<string, number>) {
  const G = WORK_MAP_GEOMETRY;
  const gap = G.timelineRowGap;
  if (to.column > from.column) {
    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y;
    if (to.column === from.column + 1) {
      const midY = y1 + gap / 2;
      return { path: roundedPath([[x1, y1], [x1, midY], [x2, midY], [x2, y2]]), labelX: (x1 + x2) / 2, labelY: midY };
    }
    // Skipping rows: cross over in the gap under the source, run down the target lane's
    // gutter (left of its cards), and come in through the gap above the target.
    const gutterX = (laneLeft.get(to.node.laneId) ?? to.x) + 9;
    const outY = y1 + gap / 2;
    const inY = y2 - gap / 2;
    return {
      path: roundedPath([[x1, y1], [x1, outY], [gutterX, outY], [gutterX, inY], [x2, inY], [x2, y2]]),
      labelX: gutterX,
      labelY: (outY + inY) / 2,
    };
  }
  if (to.column === from.column) {
    // Same step: side to side.
    const leftToRight = to.x >= from.x;
    const x1 = leftToRight ? from.x + from.width : from.x;
    const x2 = leftToRight ? to.x : to.x + to.width;
    const y1 = from.y + from.height / 2;
    const y2 = to.y + to.height / 2;
    const midX = (x1 + x2) / 2;
    return { path: roundedPath([[x1, y1], [midX, y1], [midX, y2], [x2, y2]]), labelX: midX, labelY: (y1 + y2) / 2 };
  }
  // Pointing back up (e.g. "returns"): leave on the right, come back in from the right.
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x + to.width;
  const y2 = to.y + to.height / 2;
  const outX = Math.max(x1, x2) + 18;
  return { path: roundedPath([[x1, y1], [outX, y1], [outX, y2], [x2, y2]]), labelX: outX, labelY: (y1 + y2) / 2 };
}

function placeEdges(map: Pick<WorkMap, "edges">, byId: Map<string, PlacedNode>, context: RouteContext): PlacedEdge[] {
  return map.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    return [{ edge, ...edgePath(from, to, edge.kind, context) }];
  });
}

export function layoutWorkMap(map: WorkMap, mode: "map" | "timeline"): WorkMapLayout {
  return mode === "map" ? layoutHorizontalMap(map) : layoutVerticalTimeline(map);
}

function layoutHorizontalMap(map: WorkMap): WorkMapLayout {
  const G = WORK_MAP_GEOMETRY;
  const columns = assignColumns(map);
  const columnCount = Math.max(0, ...columns.values()) + 1;
  const left = G.pad;
  const columnX = Array.from({ length: columnCount }, (_, index) => left + index * (G.nodeWidth + G.colGap));
  const placed: PlacedNode[] = [];

  // Stack each column, then centre the columns against the tallest.
  const byColumn = new Map<number, WorkMapNode[]>();
  for (const node of map.nodes) byColumn.set(columns.get(node.id)!, [...(byColumn.get(columns.get(node.id)!) ?? []), node]);
  const tallest = Math.max(...[...byColumn.values()].map((list) => list.length));
  const fullHeight = tallest * G.nodeHeight + (tallest - 1) * G.rowGap;
  const skips = map.edges.some((edge) => {
    const a = columns.get(edge.from);
    const b = columns.get(edge.to);
    return a !== undefined && b !== undefined && b - a > 1;
  });
  const top0 = G.pad + (skips ? 28 : 0);
  for (const [column, list] of byColumn) {
    const height = list.length * G.nodeHeight + (list.length - 1) * G.rowGap;
    const top = top0 + (fullHeight - height) / 2;
    list.forEach((node, index) => {
      placed.push({ node, column, x: columnX[column]!, y: top + index * (G.nodeHeight + G.rowGap), width: G.nodeWidth, height: G.nodeHeight });
    });
  }
  const byId = new Map(placed.map((entry) => [entry.node.id, entry]));
  return {
    width: left + columnCount * (G.nodeWidth + G.colGap) - G.colGap + G.pad,
    height: top0 + fullHeight + G.rowGap + G.pad,
    nodes: placed,
    edges: placeEdges(map, byId, { overheadY: G.pad + 6 }),
    lanes: [],
    columnX,
    rowY: [],
  };
}

function layoutVerticalTimeline(map: WorkMap): WorkMapLayout {
  const G = WORK_MAP_GEOMETRY;
  const rows = assignColumns(map, { attachedStep: 1 });
  const rowCount = Math.max(0, ...rows.values()) + 1;
  const top = G.pad + G.laneHeaderHeight;
  const rowY = Array.from({ length: rowCount }, (_, index) => top + G.lanePadding + index * (G.nodeHeight + G.timelineRowGap));

  // Each lane is as wide as the most cards it has on any one row.
  const placed: PlacedNode[] = [];
  const lanes: PlacedLane[] = [];
  let left = G.pad + G.axisWidth;
  for (const lane of map.lanes) {
    const laneNodes = map.nodes.filter((node) => node.laneId === lane.id);
    const perRow = new Map<number, number>();
    let across = 1;
    const slots: Array<{ node: WorkMapNode; row: number; slot: number }> = [];
    for (const node of laneNodes) {
      const row = rows.get(node.id)!;
      const slot = perRow.get(row) ?? 0;
      perRow.set(row, slot + 1);
      across = Math.max(across, slot + 1);
      slots.push({ node, row, slot });
    }
    const width = G.lanePadding * 2 + across * G.nodeWidth + (across - 1) * G.rowGap;
    for (const { node, row, slot } of slots) {
      // Centre a row's cards in the lane when it has fewer than the widest row.
      const inRow = perRow.get(row)!;
      const rowWidth = inRow * G.nodeWidth + (inRow - 1) * G.rowGap;
      const offset = (width - rowWidth) / 2;
      placed.push({
        node,
        column: row,
        x: left + offset + slot * (G.nodeWidth + G.rowGap),
        y: rowY[row]!,
        width: G.nodeWidth,
        height: G.nodeHeight,
      });
    }
    lanes.push({ id: lane.id, left, width, top: G.pad, height: 0 });
    left += width + G.laneGap;
  }
  const bottom = top + G.lanePadding * 2 + rowCount * G.nodeHeight + (rowCount - 1) * G.timelineRowGap;
  for (const lane of lanes) lane.height = bottom - lane.top;
  const byId = new Map(placed.map((entry) => [entry.node.id, entry]));
  const laneLeft = new Map(lanes.map((lane) => [lane.id, lane.left]));
  return {
    width: left - G.laneGap + G.pad,
    height: bottom + G.pad,
    nodes: placed,
    edges: map.edges.flatMap((edge) => {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      if (!from || !to) return [];
      return [{ edge, ...verticalEdgePath(from, to, laneLeft) }];
    }),
    lanes,
    columnX: [],
    rowY,
  };
}
