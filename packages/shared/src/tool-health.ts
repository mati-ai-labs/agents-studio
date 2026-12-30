/**
 * Tool health: per-agent MCP server startup outcomes aggregated from the
 * `mcpServers` list the Claude CLI reports in its `system/init` event
 * (stored on `heartbeat_runs.result_json.mcpServers`).
 */

export interface ToolHealthServer {
  name: string;
  source: string | null;
  connected: number;
  failed: number;
  other: number;
  lastFailedRunId: string | null;
  lastFailedAt: string | null;
}

export interface ToolHealthAgent {
  agentId: string;
  runsWithData: number;
  servers: ToolHealthServer[];
}

export interface ToolHealthResponse {
  limit: number;
  agents: ToolHealthAgent[];
}

export interface ToolHealthRunInput {
  runId: string;
  finishedAt: Date | string | null;
  /** Raw `resultJson.mcpServers`; anything that is not an array is treated as no data. */
  mcpServers: unknown;
}

const FAILED_STATUSES = new Set(["failed", "needs-auth"]);

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Aggregate one agent's runs. Runs must be passed newest first; runs with
 * missing or malformed `mcpServers` are ignored.
 */
export function aggregateToolHealthForAgent(agentId: string, runs: ToolHealthRunInput[]): ToolHealthAgent {
  const servers = new Map<string, ToolHealthServer>();
  let runsWithData = 0;
  for (const run of runs) {
    if (!Array.isArray(run.mcpServers)) continue;
    runsWithData += 1;
    for (const raw of run.mcpServers) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.name !== "string" || !entry.name || typeof entry.status !== "string") continue;
      const source = typeof entry.source === "string" && entry.source ? entry.source : null;
      const key = `${entry.name}\u0000${source ?? ""}`;
      let agg = servers.get(key);
      if (!agg) {
        agg = { name: entry.name, source, connected: 0, failed: 0, other: 0, lastFailedRunId: null, lastFailedAt: null };
        servers.set(key, agg);
      }
      if (entry.status === "connected") agg.connected += 1;
      else if (FAILED_STATUSES.has(entry.status)) {
        agg.failed += 1;
        if (agg.lastFailedRunId === null) {
          agg.lastFailedRunId = run.runId;
          agg.lastFailedAt = toIso(run.finishedAt);
        }
      } else agg.other += 1;
    }
  }
  return {
    agentId,
    runsWithData,
    servers: [...servers.values()].sort((a, b) => b.failed - a.failed || a.name.localeCompare(b.name)),
  };
}

export function clampToolHealthLimit(raw: unknown): number {
  const n = typeof raw === "string" ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(n)) return 10;
  return Math.max(1, Math.min(50, n));
}
