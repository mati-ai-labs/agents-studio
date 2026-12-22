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

  it("timeline runs top to bottom, one row per step, each row naming its agent on the left", () => {
    const layout = layoutWorkMap(map, "timeline");
    // Rows go down the page in time order.
    for (let index = 1; index < layout.lanes.length; index += 1) {
      expect(layout.lanes[index]!.top).toBeGreaterThan(layout.lanes[index - 1]!.top);
    }
    expect(layout.lanes.map((row) => row.laneId)).toEqual([
      "routine", "yc", "yc", "yc", "yc", "yc", "slip", "slip", "mapper", "registry",
    ]);
    // Every card sits inside its row, to the right of the agent column, and the row is its own lane.
    for (const placed of layout.nodes) {
      const row = layout.lanes[placed.column]!;
      expect(row.laneId).toBe(placed.node.laneId);
      expect(placed.y).toBeGreaterThan(row.top);
      expect(placed.y + placed.height).toBeLessThanOrEqual(row.top + row.height);
      expect(placed.x).toBeGreaterThan(row.left + WORK_MAP_GEOMETRY.agentColumnWidth);
    }
    const y = (id: string) => layout.nodes.find((placed) => placed.node.id === id)!.y;
    const order = ["fire", "t1440", "sk-scan", "list", "score", "pick", "t1442", "o1442", "t1443", "reg"];
    for (let index = 1; index < order.length; index += 1) {
      expect(y(order[index]!), order[index]).toBeGreaterThan(y(order[index - 1]!));
    }
    // Parallel work shares a row, side by side.
    const slip = layout.nodes.filter((placed) => placed.node.id === "t1442" || placed.node.id === "t1441");
    expect(slip[0]!.y).toBe(slip[1]!.y);
    expect(slip[0]!.x).not.toBe(slip[1]!.x);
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
