import { describe, expect, it } from "vitest";
import { workMapSchema } from "@paperclipai/shared";
import fixture from "./__fixtures__/the-1440-work-map.json";
import fixtureV2 from "./__fixtures__/the-1440-work-map-v2.json";
import { assignColumns, layoutWorkMap, WORK_MAP_GEOMETRY } from "./work-map-layout";

const map = workMapSchema.parse(fixture);

describe("THE-1440 reference work map", () => {
  it("is a valid work map", () => {
    expect(map.nodes).toHaveLength(14);
    expect(map.lanes.map((lane) => lane.label)).toEqual([
      "Weekly YC & Emerging Ventures Scan",
      "YC Analysis Agent",
      "Slipstream runs",
      "Market → Concept Mapper",
      "Partner & Pain-Point Registry",
    ]);
  });

  it("orders the work: routine → task (+skills, list) → scoring → pick → slipstream (+outputs) → publishers → registry", () => {
    const column = assignColumns(map);
    // Skills a task used and outputs it produced sit in its column.
    expect(column.get("sk-scan")).toBe(column.get("t1440"));
    expect(column.get("list")).toBe(column.get("t1440"));
    expect(column.get("o1442")).toBe(column.get("t1442"));
    expect(Math.max(...column.values()) + 1).toBe(7);
    const order = ["fire", "t1440", "score", "pick", "t1442", "t1443", "reg"];
    for (let index = 1; index < order.length; index += 1) {
      expect(column.get(order[index]!)!, order[index]).toBeGreaterThan(column.get(order[index - 1]!)!);
    }
    // The two branches run side by side.
    expect(column.get("t1441")).toBe(column.get("t1442"));
    expect(column.get("t1444")).toBe(column.get("t1443"));
    expect(column.get("sk-slip")).toBe(column.get("sk-scan"));
  });

  it("timeline: one band per agent turn going down, steps left to right, the agent named once", () => {
    const layout = layoutWorkMap(map, "timeline");
    // Bands go down the page in time order.
    for (let index = 1; index < layout.lanes.length; index += 1) {
      expect(layout.lanes[index]!.top).toBeGreaterThan(layout.lanes[index - 1]!.top);
    }
    expect(layout.lanes.map((row) => row.laneId)).toEqual([
      "routine", "yc", "slip", "mapper", "registry",
    ]);
    // Every card sits inside its agent's band, to the right of the agent column.
    for (const placed of layout.nodes) {
      const row = layout.lanes[placed.band!]!;
      expect(row.laneId).toBe(placed.node.laneId);
      expect(placed.y).toBeGreaterThan(row.top);
      expect(placed.y + placed.height).toBeLessThanOrEqual(row.top + row.height);
      expect(placed.x).toBeGreaterThan(row.left + WORK_MAP_GEOMETRY.agentColumnWidth);
    }
    // Time order: down the bands, then left to right across a band.
    const at = (id: string) => {
      const placed = layout.nodes.find((entry) => entry.node.id === id)!;
      return [placed.band!, placed.x] as const;
    };
    const order = ["fire", "t1440", "sk-scan", "list", "score", "pick", "t1442", "o1442", "t1443", "reg"];
    for (let index = 1; index < order.length; index += 1) {
      const [band, x] = at(order[index]!);
      const [prevBand, prevX] = at(order[index - 1]!);
      expect(band > prevBand || (band === prevBand && x > prevX), order[index]).toBe(true);
    }
    // Back-to-back steps by one agent share its band and run left to right.
    const yc = ["t1440", "sk-scan", "list", "score", "pick"].map(at);
    expect(new Set(yc.map(([band]) => band)).size).toBe(1);
    // Parallel work stacks in one slot.
    const slip = layout.nodes.filter((placed) => placed.node.id === "t1442" || placed.node.id === "t1441");
    expect(slip[0]!.x).toBe(slip[1]!.x);
    expect(slip[0]!.y).not.toBe(slip[1]!.y);
    expect(layout.lanes.find((row) => row.laneId === "routine")!.at).toBe("2026-12-21T04:30:25.000Z");
    expect(layout.edges).toHaveLength(map.edges.length);
  });

  it("map runs left to right", () => {
    const layout = layoutWorkMap(map, "map");
    const x = (id: string) => layout.nodes.find((placed) => placed.node.id === id)!.x;
    expect(x("t1440")).toBeGreaterThan(x("fire"));
    expect(x("pick")).toBeGreaterThan(x("score"));
    expect(x("reg")).toBeGreaterThan(x("t1443"));
    expect(layout.lanes).toHaveLength(0);
  });

  it("map stacks parallel branches in the same column without overlap", () => {
    const layout = layoutWorkMap(map, "map");
    const byColumn = new Map<number, number[]>();
    for (const placed of layout.nodes) byColumn.set(placed.column, [...(byColumn.get(placed.column) ?? []), placed.y]);
    for (const ys of byColumn.values()) {
      const sorted = [...ys].sort((a, b) => a - b);
      for (let index = 1; index < sorted.length; index += 1) {
        expect(sorted[index]! - sorted[index - 1]!).toBeGreaterThanOrEqual(WORK_MAP_GEOMETRY.nodeHeight);
      }
    }
  });
});

describe("timeline staircase (THE-1440 as rebuilt with a Deep dives lane)", () => {
  const layout = layoutWorkMap(workMapSchema.parse(fixtureV2), "timeline");
  const node = (id: string) => layout.nodes.find((placed) => placed.node.id === id)!;
  /** Points of the polyline, ignoring the rounded-corner curves. */
  const points = (path: string) => [...path.matchAll(/[ML] ([\d.-]+) ([\d.-]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);

  it("starts a band one column right of the card it carries on from", () => {
    expect(node("t1440").column).toBe(node("fire").column + 1);
    expect(node("pull").column).toBe(node("t1440").column + 1);
    expect(node("ask").column).toBe(node("close").column + 1);
    expect(node("expl").column).toBe(node("ask").column + 1);
    expect(node("t1442").column).toBe(node("pick").column + 1);
    expect(node("reg").column).toBe(node("t1443").column + 1);
  });

  it("steps down and across without doubling back", () => {
    for (const [from, to] of [["fire", "t1440"], ["t1440", "pull"], ["close", "ask"], ["pick", "t1442"], ["t1443", "reg"]]) {
      const placed = layout.edges.find((entry) => entry.edge.from === from && entry.edge.to === to)!;
      const xs = points(placed.path).map(([x]) => x!);
      for (let index = 1; index < xs.length; index += 1) expect(xs[index]!, `${from} → ${to}`).toBeGreaterThanOrEqual(xs[index - 1]!);
    }
  });

  it("wraps a band that would run past the last column instead of widening the canvas", () => {
    // The scan's four steps can't start right of "pull", so they start back at the left.
    expect(node("fb").column).toBe(0);
    const columns = Math.max(...layout.nodes.map((placed) => placed.column)) + 1;
    expect(columns).toBe(WORK_MAP_GEOMETRY.timelineColumns);
  });

  it("never overlaps two cards", () => {
    for (const a of layout.nodes) {
      for (const b of layout.nodes) {
        if (a === b) continue;
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlap, `${a.node.id} / ${b.node.id}`).toBe(false);
      }
    }
  });
});
