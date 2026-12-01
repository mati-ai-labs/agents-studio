import { describe, expect, it } from "vitest";
import { parseClaudeRateLimitHeaders } from "./quota.js";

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
