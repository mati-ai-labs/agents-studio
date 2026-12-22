import { describe, expect, it } from "vitest";
import { workMapSchema } from "@paperclipai/shared";
import fixture from "./__fixtures__/the-1440-work-map.json";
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

  it("timeline puts every node in its lane band", () => {
    const layout = layoutWorkMap(map, "timeline");
    const laneById = new Map(layout.lanes.map((lane) => [lane.id, lane]));
    for (const placed of layout.nodes) {
      const lane = laneById.get(placed.node.laneId)!;
      expect(placed.y).toBeGreaterThanOrEqual(lane.top);
      expect(placed.y + placed.height).toBeLessThanOrEqual(lane.top + lane.height);
      expect(placed.x).toBeGreaterThanOrEqual(WORK_MAP_GEOMETRY.laneLabelWidth);
    }
    // Two Slipstream tasks share a column and a lane, so they stack.
    const slip = layout.nodes.filter((placed) => placed.node.id === "t1442" || placed.node.id === "t1441");
    expect(slip[0]!.x).toBe(slip[1]!.x);
    expect(slip[0]!.y).not.toBe(slip[1]!.y);
    expect(layout.edges).toHaveLength(map.edges.length);
  });

  it("timeline is swimlanes: one row per agent (stacked top to bottom), time left to right", () => {
    const layout = layoutWorkMap(map, "timeline");
    expect(layout.lanes.map((lane) => lane.id)).toEqual(["routine", "yc", "slip", "mapper", "registry"]);
    for (let index = 1; index < layout.lanes.length; index += 1) {
      expect(layout.lanes[index]!.top).toBeGreaterThan(layout.lanes[index - 1]!.top);
    }
    const x = (id: string) => layout.nodes.find((placed) => placed.node.id === id)!.x;
    // Unlike the map, skills and outputs come after their task in time, along the row.
    const order = ["fire", "t1440", "sk-scan", "list", "score", "pick", "t1442", "o1442", "t1443", "reg"];
    for (let index = 1; index < order.length; index += 1) {
      expect(x(order[index]!), order[index]).toBeGreaterThan(x(order[index - 1]!));
    }
    const mapLayout = layoutWorkMap(map, "map");
    const mapX = (id: string) => mapLayout.nodes.find((placed) => placed.node.id === id)!.x;
    expect(mapX("sk-scan")).toBe(mapX("t1440"));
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
