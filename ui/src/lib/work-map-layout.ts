import type { WorkMap, WorkMapEdge, WorkMapNode } from "@paperclipai/shared";

/**
 * Lays out a work map two ways from the same graph:
 *
 * - "map": a left-to-right flow. Columns are steps (longest path from where the work
 *   started), rows stack whatever happened at the same step.
 * - "timeline": the same columns, but each lane (agent, routine, registry…) gets its
 *   own row band, so you can read who did what, in order.
 *
 * Both share columns, so a node sits at the same x in either view.
 */

export const WORK_MAP_GEOMETRY = {
  nodeWidth: 204,
  nodeHeight: 88,
  colGap: 56,
  rowGap: 22,
  /** Timeline: room on the left for lane labels. */
  laneLabelWidth: 200,
  lanePadding: 16,
  laneGap: 12,
  pad: 24,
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
  top: number;
  height: number;
}

export interface WorkMapLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  lanes: PlacedLane[];
  /** x of each column's left edge, for axis labels. */
  columnX: number[];
}

/** Edges that point back in time don't decide columns. */
const BACKWARD_KINDS = new Set(["returns"]);
/**
 * A skill a task used, or an output it produced, sits in the task's own column
 * (stacked under it) rather than a column of its own.
 */
const ATTACHED_KINDS = new Set(["uses", "produces"]);

/** Column = longest forward path from a source; ties keep the order the builder wrote. */
export function assignColumns(map: Pick<WorkMap, "nodes" | "edges">): Map<string, number> {
  const order = new Map(map.nodes.map((node, index) => [node.id, index]));
  const incoming = new Map<string, Array<{ from: string; step: number }>>();
  for (const edge of map.edges) {
    if (BACKWARD_KINDS.has(edge.kind)) continue;
    if (!order.has(edge.from) || !order.has(edge.to)) continue;
    // Ignore edges the builder wrote "backwards" in node order; they'd make cycles.
    if (order.get(edge.from)! >= order.get(edge.to)!) continue;
    const step = ATTACHED_KINDS.has(edge.kind) ? 0 : 1;
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), { from: edge.from, step }]);
  }
  const column = new Map<string, number>();
  for (const node of map.nodes) {
    const parents = incoming.get(node.id) ?? [];
    column.set(node.id, parents.length === 0 ? 0 : Math.max(...parents.map((parent) => (column.get(parent.from) ?? 0) + parent.step)));
  }
  return column;
}

function edgePath(from: PlacedNode, to: PlacedNode, kind: WorkMapEdge["kind"]) {
  const G = WORK_MAP_GEOMETRY;
  if (to.column > from.column) {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    const bend = Math.max(24, (x2 - x1) / 2);
    return {
      path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2,
    };
  }
  if (to.column === from.column) {
    // Same column (a skill used, an output produced): loop out to the left and back in,
    // so the line never runs through the cards stacked in between.
    const x = from.x;
    const y1 = from.y + from.height / 2;
    const y2 = to.y + to.height / 2;
    const reach = 18 + Math.min(14, Math.abs(y2 - y1) / 12);
    return {
      path: `M ${x} ${y1} C ${x - reach} ${y1}, ${x - reach} ${y2}, ${x} ${y2}`,
      labelX: x - reach,
      labelY: (y1 + y2) / 2,
    };
  }
  // Pointing back (e.g. "returns"): loop under both cards.
  const x1 = from.x + from.width / 2;
  const y1 = from.y + from.height;
  const x2 = to.x + to.width / 2;
  const y2 = to.y + to.height;
  const dip = Math.max(y1, y2) + G.rowGap + (kind === "returns" ? 8 : 0);
  return {
    path: `M ${x1} ${y1} C ${x1} ${dip}, ${x2} ${dip}, ${x2} ${y2}`,
    labelX: (x1 + x2) / 2,
    labelY: dip - 4,
  };
}

function placeEdges(map: Pick<WorkMap, "edges">, byId: Map<string, PlacedNode>): PlacedEdge[] {
  return map.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    return [{ edge, ...edgePath(from, to, edge.kind) }];
  });
}

export function layoutWorkMap(map: WorkMap, mode: "map" | "timeline"): WorkMapLayout {
  const G = WORK_MAP_GEOMETRY;
  const columns = assignColumns(map);
  const columnCount = Math.max(0, ...columns.values()) + 1;
  const left = mode === "timeline" ? G.laneLabelWidth + G.pad : G.pad;
  const columnX = Array.from({ length: columnCount }, (_, index) => left + index * (G.nodeWidth + G.colGap));
  const placed: PlacedNode[] = [];
  const lanes: PlacedLane[] = [];

  if (mode === "map") {
    // Stack each column, then centre the columns against the tallest.
    const byColumn = new Map<number, WorkMapNode[]>();
    for (const node of map.nodes) byColumn.set(columns.get(node.id)!, [...(byColumn.get(columns.get(node.id)!) ?? []), node]);
    const tallest = Math.max(...[...byColumn.values()].map((list) => list.length));
    const fullHeight = tallest * G.nodeHeight + (tallest - 1) * G.rowGap;
    for (const [column, list] of byColumn) {
      const height = list.length * G.nodeHeight + (list.length - 1) * G.rowGap;
      const top = G.pad + (fullHeight - height) / 2;
      list.forEach((node, index) => {
        placed.push({
          node,
          column,
          x: columnX[column]!,
          y: top + index * (G.nodeHeight + G.rowGap),
          width: G.nodeWidth,
          height: G.nodeHeight,
        });
      });
    }
    const byId = new Map(placed.map((entry) => [entry.node.id, entry]));
    return {
      width: left + columnCount * (G.nodeWidth + G.colGap) - G.colGap + G.pad,
      height: G.pad * 2 + fullHeight + G.rowGap,
      nodes: placed,
      edges: placeEdges(map, byId),
      lanes,
      columnX,
    };
  }

  // Timeline: one band per lane; nodes sharing a lane and column stack inside the band.
  let top = G.pad;
  const laneOrder = map.lanes.map((lane) => lane.id);
  for (const laneId of laneOrder) {
    const laneNodes = map.nodes.filter((node) => node.laneId === laneId);
    const stackDepth = new Map<number, number>();
    let rows = 1;
    for (const node of laneNodes) {
      const column = columns.get(node.id)!;
      const depth = stackDepth.get(column) ?? 0;
      stackDepth.set(column, depth + 1);
      rows = Math.max(rows, depth + 1);
      placed.push({
        node,
        column,
        x: columnX[column]!,
        y: top + G.lanePadding + depth * (G.nodeHeight + G.rowGap),
        width: G.nodeWidth,
        height: G.nodeHeight,
      });
    }
    const height = G.lanePadding * 2 + rows * G.nodeHeight + (rows - 1) * G.rowGap;
    lanes.push({ id: laneId, top, height });
    top += height + G.laneGap;
  }
  const byId = new Map(placed.map((entry) => [entry.node.id, entry]));
  return {
    width: left + columnCount * (G.nodeWidth + G.colGap) - G.colGap + G.pad,
    height: top - G.laneGap + G.pad,
    nodes: placed,
    edges: placeEdges(map, byId),
    lanes,
    columnX,
  };
}
