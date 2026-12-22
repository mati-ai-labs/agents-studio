import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Issue, IssueWorkMapRecord } from "@paperclipai/shared";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { workMapsApi } from "../../api/workMaps";
import { queryKeys } from "../../lib/queryKeys";
import { timeAgo } from "../../lib/timeAgo";
import { buildFallbackWorkMap } from "../../lib/work-map-fallback";
import { buildAgentMapLayout, type WorkUpdateWorkflow } from "../../lib/work-updates";
import { IssueId, StatusChip, issueIdText, type AssigneeName } from "./primitives";
import { useRunOutputs } from "./useRunOutputs";
import { WorkMapCanvas, WorkMapLegend } from "./WorkMapCanvas";

export type TaskView = "map" | "timeline";
export type TaskViewTarget = Pick<WorkUpdateWorkflow, "root" | "runs" | "status" | "latestActivityAt">;

const VIEWS: Array<{ value: TaskView; label: string }> = [
  { value: "map", label: "Agent map" },
  { value: "timeline", label: "Timeline" },
];

export function TaskViewDialog({
  target,
  view,
  onViewChange,
  onClose,
  issueLinkState,
  assigneeName,
  projectName,
  issueById,
}: {
  target: TaskViewTarget | null;
  view: TaskView;
  onViewChange: (view: TaskView) => void;
  onClose: () => void;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  projectName: (projectId: string | null) => string | null;
  issueById: ReadonlyMap<string, Issue>;
}) {
  const queryClient = useQueryClient();
  const rootId = target?.root?.id ?? null;

  const { data: record, isLoading: recordLoading } = useQuery({
    queryKey: rootId ? queryKeys.issues.workMap(rootId) : ["issues", "work-map", "__none__"],
    queryFn: () => workMapsApi.get(rootId!),
    enabled: !!rootId,
    refetchInterval: (query) => ((query.state.data as IssueWorkMapRecord | null | undefined)?.status === "building" ? 5000 : false),
  });
  const build = useMutation({
    mutationFn: () => workMapsApi.build(rootId!),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.issues.workMap(rootId!), next);
    },
  });

  const runIssues = useMemo(() => (target ? buildAgentMapLayout(target).rows.map((row) => row.run.issue) : []), [target]);
  const needsFallback = !!target && !record?.map;
  const { byIssueId } = useRunOutputs(runIssues, needsFallback);
  const fallback = useMemo(
    () => (target && needsFallback ? buildFallbackWorkMap(target, { assigneeName, outputsByIssueId: byIssueId }) : null),
    [assigneeName, byIssueId, needsFallback, target],
  );

  if (!target) return null;
  const root = target.root;
  const map = record?.map ?? fallback;
  const agentBuilt = !!record?.map;
  const project = projectName(root?.projectId ?? null);
  const id = root ? issueIdText(root) : "this task";
  const building = record?.status === "building";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="wu flex h-[calc(100dvh-2rem)] max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100%-2rem)]">
        <div className="flex min-w-0 shrink-0 flex-wrap items-end justify-between gap-4 px-5 pb-3 pt-5 sm:px-7">
          <div className="flex min-w-0 flex-col gap-1.5 pr-8">
            <div className="wu-eyebrow">Agent Studio · Work updates</div>
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusChip status={target.status} dot />
              {root ? <IssueId issue={root} /> : null}
              <DialogTitle className="m-0 text-xl font-bold tracking-[-0.01em]">{root?.title ?? "Parent task"}</DialogTitle>
            </div>
            <DialogDescription className="m-0 max-w-[900px] text-sm wu-muted">
              {agentBuilt && map
                ? map.summary
                : view === "map"
                  ? `Agent map for ${id}: who was called, what each run did, and what came back.`
                  : `Timeline for ${id}: who handed off to whom, in order.`}
              {project ? ` ${project} ·` : ""} updated {timeAgo(new Date(target.latestActivityAt))}
            </DialogDescription>
          </div>
          <nav aria-label="Switch view" className="wu-segment">
            {VIEWS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-current={option.value === view ? "page" : undefined}
                onClick={() => onViewChange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-5 pb-4 sm:px-7">
          {root ? (
            <BuildBanner
              record={record ?? null}
              loading={recordLoading}
              agentBuilt={agentBuilt}
              building={building}
              requesting={build.isPending}
              error={build.error instanceof Error ? build.error.message : null}
              onBuild={() => build.mutate()}
            />
          ) : null}

          {map ? (
            <WorkMapCanvas map={map} mode={view} issueLinkState={issueLinkState} issueById={issueById} className="min-h-0 flex-1" />
          ) : (
            <div className="wu-card px-6 py-12 text-center wu-muted">Nothing to draw yet.</div>
          )}

          {map?.stats && map.stats.length > 0 ? (
            <div className="flex shrink-0 flex-wrap gap-2">
              {map.stats.map((stat) => (
                <div key={stat.label} className="wu-stat" style={{ padding: "8px 14px", minWidth: 120 }}>
                  <b style={{ fontSize: 18, lineHeight: "24px" }}>{stat.value}</b>
                  <span style={{ fontSize: 12 }}>{stat.label}</span>
                </div>
              ))}
            </div>
          ) : null}

          <WorkMapLegend />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BuildBanner({
  record,
  loading,
  agentBuilt,
  building,
  requesting,
  error,
  onBuild,
}: {
  record: IssueWorkMapRecord | null;
  loading: boolean;
  agentBuilt: boolean;
  building: boolean;
  requesting: boolean;
  error: string | null;
  onBuild: () => void;
}) {
  if (loading) return null;
  let message: string;
  let tone: "needs" | "plain" | "failed" = "plain";
  if (building) {
    message = `An agent is reading this work's history to build its map${record?.buildIssueIdentifier ? ` (${record.buildIssueIdentifier})` : ""}. This view updates when it's done.`;
    tone = "needs";
  } else if (record?.status === "failed" && !agentBuilt) {
    message = record.error ?? "The last build didn't save a map.";
    tone = "failed";
  } else if (agentBuilt) {
    message = `Built by an agent from the run history${record?.generatedAt ? ` ${timeAgo(record.generatedAt)}` : ""}.`;
  } else {
    message = "Auto-drawn from issue links. Have an agent read the runs and draw what actually happened: skills used, steps, decisions and where results went.";
    tone = "needs";
  }
  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2 text-[13px]"
      style={{
        border: `1px solid ${tone === "failed" ? "var(--wu-red-line)" : tone === "needs" ? "var(--wu-amber-line)" : "var(--wu-border)"}`,
        background: tone === "needs" ? "var(--wu-amber-card)" : "var(--wu-surface)",
      }}
      role="status"
    >
      <span className="wu-text-2">{error ?? message}</span>
      {building ? null : (
        <button type="button" className={agentBuilt ? "wu-btn wu-btn-sm" : "wu-btn wu-btn-dark wu-btn-sm"} onClick={onBuild} disabled={requesting}>
          {requesting ? "Starting…" : agentBuilt ? "Rebuild map" : record?.status === "failed" ? "Try again" : "Build accurate map"}
        </button>
      )}
    </div>
  );
}
