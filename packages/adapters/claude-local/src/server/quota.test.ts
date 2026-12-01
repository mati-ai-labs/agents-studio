import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClaudeQuota, parseClaudeRateLimitHeaders, resetClaudeQuotaCachesForTests, resetClaudeRateLimitProbeCacheForTests as resetProbeCacheOnly } from "./quota.js";

describe("parseClaudeRateLimitHeaders", () => {
  it("reads 5h and 7d utilization, status and reset from a Messages response", () => {
    // Shape captured from a setup-token Messages call on 2026-12-01.
    const headers = new Headers({
      "anthropic-ratelimit-unified-5h-status": "allowed",
      "anthropic-ratelimit-unified-5h-utilization": "0.15",
      "anthropic-ratelimit-unified-5h-reset": "1796154000",
      "anthropic-ratelimit-unified-7d-status": "rejected",
      "anthropic-ratelimit-unified-7d-utilization": "1.0",
      "anthropic-ratelimit-unified-7d-reset": "1796414400",
    });
    expect(parseClaudeRateLimitHeaders(headers)).toEqual([
      { key: "five_hour", usedPercent: 15, rejected: false, resetsAt: new Date(1796154000 * 1000).toISOString() },
      { key: "seven_day", usedPercent: 100, rejected: true, resetsAt: new Date(1796414400 * 1000).toISOString() },
    ]);
  });

  it("returns nothing when the headers are absent", () => {
    expect(parseClaudeRateLimitHeaders(new Headers())).toEqual([]);
  });
});

describe("fetchClaudeQuota with a setup-token", () => {
  const limitHeaders = {
    "anthropic-ratelimit-unified-5h-status": "allowed",
    "anthropic-ratelimit-unified-5h-utilization": "0.21",
    "anthropic-ratelimit-unified-5h-reset": "1796154000",
    "anthropic-ratelimit-unified-7d-status": "allowed",
    "anthropic-ratelimit-unified-7d-utilization": "0.03",
    "anthropic-ratelimit-unified-7d-reset": "1796414400",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    resetClaudeQuotaCachesForTests();
  });

  for (const [status, headers] of [
    [403, {}],
    [429, { "retry-after": "3456" }],
  ] as const) {
    it(`falls back to rate-limit headers on ${status} and stops asking the usage api`, async () => {
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        calls.push(url);
        if (url.endsWith("/api/oauth/usage")) return new Response("{}", { status, headers });
        return new Response("{}", { status: 200, headers: limitHeaders });
      }));

      const first = await fetchClaudeQuota(`sk-ant-oat01-${status}`);
      expect(first.map((w) => [w.label, w.usedPercent])).toEqual([
        ["Current session", 21],
        ["Current week (all models)", 3],
      ]);
      resetProbeCacheOnly();
      await fetchClaudeQuota(`sk-ant-oat01-${status}`);
      expect(calls.filter((u) => u.endsWith("/api/oauth/usage"))).toHaveLength(1);
      expect(calls.filter((u) => u.endsWith("/v1/messages"))).toHaveLength(2);
    });
  }
});
