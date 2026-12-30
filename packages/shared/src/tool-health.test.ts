import { describe, expect, it } from "vitest";
import { aggregateToolHealthForAgent, clampToolHealthLimit } from "./tool-health.js";

describe("aggregateToolHealthForAgent", () => {
  it("counts connected / failed (incl. needs-auth) / other and tracks newest failure", () => {
    const out = aggregateToolHealthForAgent("a1", [
      { runId: "r3", finishedAt: "2026-01-03T00:00:00Z", mcpServers: [{ name: "g", source: "user", status: "failed" }, { name: "gh", status: "connected" }] },
      { runId: "r2", finishedAt: new Date("2026-01-02T00:00:00Z"), mcpServers: [{ name: "g", source: "user", status: "needs-auth" }, { name: "gh", status: "pending" }] },
      { runId: "r1", finishedAt: "2026-01-01T00:00:00Z", mcpServers: [{ name: "g", source: "user", status: "connected" }] },
    ]);
    expect(out.runsWithData).toBe(3);
    expect(out.servers[0]).toEqual({
      name: "g", source: "user", connected: 1, failed: 2, other: 0,
      lastFailedRunId: "r3", lastFailedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(out.servers[1]).toMatchObject({ name: "gh", source: null, connected: 1, failed: 0, other: 1, lastFailedRunId: null, lastFailedAt: null });
  });

  it("groups by name and source", () => {
    const out = aggregateToolHealthForAgent("a1", [
      { runId: "r1", finishedAt: null, mcpServers: [{ name: "x", source: "user", status: "connected" }, { name: "x", source: "project", status: "failed" }] },
    ]);
    expect(out.servers).toHaveLength(2);
  });

  it("ignores runs without data and malformed entries", () => {
    const out = aggregateToolHealthForAgent("a1", [
      { runId: "r1", finishedAt: null, mcpServers: undefined },
      { runId: "r2", finishedAt: null, mcpServers: "bad" },
      { runId: "r3", finishedAt: null, mcpServers: [null, { name: "a" }, { name: "b", status: "connected" }] },
    ]);
    expect(out.runsWithData).toBe(1);
    expect(out.servers.map((s) => s.name)).toEqual(["b"]);
  });
});

describe("clampToolHealthLimit", () => {
  it("defaults to 10 and clamps to 1..50", () => {
    expect(clampToolHealthLimit(undefined)).toBe(10);
    expect(clampToolHealthLimit("abc")).toBe(10);
    expect(clampToolHealthLimit("0")).toBe(1);
    expect(clampToolHealthLimit("500")).toBe(50);
    expect(clampToolHealthLimit("7")).toBe(7);
  });
});
