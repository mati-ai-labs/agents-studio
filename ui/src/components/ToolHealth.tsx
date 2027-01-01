import { AlertTriangle } from "lucide-react";
import type { ToolHealthAgent } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { cn } from "../lib/utils";

export const TOOL_HEALTH_WARN_THRESHOLD = 2;

export interface RunMcpServer {
  name: string;
  status: string;
  source: string | null;
}

const FAILED_STATUSES = new Set(["failed", "needs-auth"]);

export function isFailedToolStatus(status: string): boolean {
  return FAILED_STATUSES.has(status);
}

/** Parse `resultJson.mcpServers`; returns null when absent/malformed or empty. */
export function parseRunMcpServers(resultJson: unknown): RunMcpServer[] | null {
  if (typeof resultJson !== "object" || resultJson === null || Array.isArray(resultJson)) return null;
  const raw = (resultJson as Record<string, unknown>).mcpServers;
  if (!Array.isArray(raw)) return null;
  const servers: RunMcpServer[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.name !== "string" || !entry.name || typeof entry.status !== "string") continue;
    servers.push({
      name: entry.name,
      status: entry.status,
      source: typeof entry.source === "string" && entry.source ? entry.source : null,
    });
  }
  return servers.length > 0 ? servers : null;
}

export function RunToolsLine({ resultJson }: { resultJson: unknown }) {
  const servers = parseRunMcpServers(resultJson);
  if (!servers) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 py-2 text-xs border-t border-border" data-testid="run-tools-line">
      <span className="text-muted-foreground">Tools</span>
      {servers.map((server, i) => {
        const failed = isFailedToolStatus(server.status);
        return (
          <span
            key={`${server.name}-${server.source ?? ""}-${i}`}
            className={cn("font-mono", failed ? "text-destructive font-medium" : "text-foreground")}
          >
            {server.name}
            {failed ? ` ${server.source ? `(${server.source}) ` : ""}${server.status}` : ""}
          </span>
        );
      })}
    </div>
  );
}

export function ToolHealthBanner({
  health,
  agentRouteId,
}: {
  health: ToolHealthAgent | null | undefined;
  agentRouteId: string;
}) {
  if (!health || health.runsWithData <= 0) return null;
  const flagged = health.servers.filter((s) => s.failed >= TOOL_HEALTH_WARN_THRESHOLD);
  if (flagged.length === 0) return null;
  return (
    <div
      role="alert"
      className="space-y-1 rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-400/40 dark:bg-amber-950/30 dark:text-amber-200"
      data-testid="tool-health-banner"
    >
      {flagged.map((server) => (
        <div key={`${server.name}-${server.source ?? ""}`} className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <span className="font-mono">{server.name}</span> failed to start in {server.failed} of the last{" "}
            {health.runsWithData} runs
            {server.lastFailedRunId ? (
              <>
                {" · "}
                <Link
                  to={`/agents/${agentRouteId}/runs/${server.lastFailedRunId}`}
                  className="underline underline-offset-2"
                >
                  View last failed run
                </Link>
              </>
            ) : null}
          </span>
        </div>
      ))}
    </div>
  );
}
