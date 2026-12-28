import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRoutinesApi = vi.hoisted(() => ({ create: vi.fn(), createTrigger: vi.fn() }));
vi.mock("../api/routines", () => ({ routinesApi: mockRoutinesApi }));

import {
  buildKitRoutinePayload,
  buildKitTriggerPayload,
  createKitRoutines,
  isO11KitUrl,
  isPermissiveLicense,
  isWarningEffect,
} from "./o11Kit";

const outbound = { id: "outbound", skill: "gtm-outbound", summary: "Outbound", cron: ["0 8 * * 1-5"] };

describe("o11 kit helpers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("detects kit URLs only", () => {
    expect(isO11KitUrl("https://go.o11.ai/kits/gtm")).toBe(true);
    expect(isO11KitUrl("  https://go.o11.ai/kits/gtm/ ")).toBe(true);
    expect(isO11KitUrl("https://github.com/o/r")).toBe(false);
    expect(isO11KitUrl("https://go.o11.ai/other/gtm")).toBe(false);
  });

  it("gates non-permissive licenses", () => {
    for (const l of ["MIT", "Apache-2.0", "BSD-3-Clause"]) expect(isPermissiveLicense(l)).toBe(true);
    for (const l of ["Proprietary", "GPL-3.0", "Apache-1.1", "MIT-0 or GPL", "", null]) expect(isPermissiveLicense(l)).toBe(false);
  });

  it("highlights send and spend effects", () => {
    expect(isWarningEffect("send")).toBe(true);
    expect(isWarningEffect("spend")).toBe(true);
    expect(isWarningEffect("read")).toBe(false);
  });

  it("builds paused routine and cron trigger payloads", () => {
    expect(buildKitRoutinePayload(outbound, "agent-1")).toMatchObject({
      status: "paused",
      assigneeAgentId: "agent-1",
      description: "Run the gtm-outbound skill",
    });
    expect(buildKitTriggerPayload("0 8 * * 1-5", "UTC")).toEqual({
      kind: "schedule", label: "schedule", enabled: true, cronExpression: "0 8 * * 1-5", timezone: "UTC",
    });
  });

  it("creates one routine per workflow with a trigger per cron", async () => {
    mockRoutinesApi.create.mockResolvedValue({ id: "r1" });
    mockRoutinesApi.createTrigger.mockResolvedValue({});
    const two = { ...outbound, id: "two", cron: ["0 8 * * 1-5", "0 14 * * 1-5"] };
    const out = await createKitRoutines("c1", [outbound, two], "agent-1", "UTC");
    expect(mockRoutinesApi.create).toHaveBeenCalledTimes(2);
    expect(mockRoutinesApi.createTrigger).toHaveBeenCalledTimes(3);
    expect(out).toEqual({ created: ["outbound", "two"], failures: [] });
  });

  it("reports failed creates instead of swallowing them", async () => {
    mockRoutinesApi.create.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ id: "r2" });
    mockRoutinesApi.createTrigger.mockResolvedValue({});
    const out = await createKitRoutines("c1", [outbound, { ...outbound, id: "b" }], "a", "UTC");
    expect(out.failures).toEqual([{ workflowId: "outbound", message: "boom" }]);
    expect(out.created).toEqual(["b"]);
  });
});

describe("kit import guards", () => {
  it("looksLikeUrl detects http(s) links", async () => {
    const { looksLikeUrl } = await import("./o11Kit");
    expect(looksLikeUrl(" https://x.io/a")).toBe(true);
    expect(looksLikeUrl("My skill")).toBe(false);
  });
  it("kitNeedsAgent is true only with workflows and no agent", async () => {
    const { kitNeedsAgent } = await import("./o11Kit");
    expect(kitNeedsAgent(["a"], null)).toBe(true);
    expect(kitNeedsAgent(["a"], "x")).toBe(false);
    expect(kitNeedsAgent([], null)).toBe(false);
  });
});
