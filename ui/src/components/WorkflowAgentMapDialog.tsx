import { type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Issue, IssueAttachment, IssueWorkProduct } from "@paperclipai/shared";
import { ArrowDown, ArrowRight, FileText, Link2, Webhook } from "lucide-react";
import { issuesApi } from "../api/issues";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { queryKeys } from "../lib/queryKeys";
import { timeAgo } from "../lib/timeAgo";
import { cn } from "../lib/utils";
import {
  buildAgentMapLayout,
  isEarlierAttemptStatus,
  workUpdateActivityAt,
  type WorkUpdateWorkflow,
} from "../lib/work-updates";
import { deriveInitials } from "./Identity";
import { IssueLink, WorkUpdateStatusChip } from "./WorkUpdatesInboxView";
import { WorkflowTimeline } from "./WorkflowTimeline";

export type WorkflowView = "map" | "timeline";

type AgentMapWorkflow = Pick<WorkUpdateWorkflow, "root" | "runs" | "status" | "latestActivityAt">;

export interface RunOutput {
  key: string;
  kind: "document" | "link";
  title: string;
  href: string | null;
  issueId: string;
  createdAt: Date | string | null;
}

function toRunOutputs(
  issueId: string,
  attachments: IssueAttachment[] = [],
  workProducts: IssueWorkProduct[] = [],
): RunOutput[] {
  return [
    ...attachments.map((attachment) => ({
      key: `attachment:${attachment.id}`,
      kind: "document" as const,
      title: attachment.originalFilename ?? "Attachment",
      href: attachment.contentPath,
      issueId,
      createdAt: attachment.createdAt,
    })),
    ...workProducts.map((product) => ({
      key: `work-product:${product.id}`,
      kind: product.url ? ("link" as const) : ("document" as const),
      title: product.title,
      href: product.url,
      issueId,
      createdAt: product.createdAt,
    })),
  ];
}

const VIEW_LABELS: Record<WorkflowView, string> = { map: "Agent map", timeline: "Timeline" };

function AgentBadge({ name, you = false }: { name: string; you?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold",
        you ? "bg-foreground text-background" : "bg-muted text-foreground",
      )}
      aria-hidden="true"
    >
      {deriveInitials(name)}
    </span>
  );
}

function Lane({
  title,
  hint,
  tone,
  className,
  children,
}: {
  title: string;
  hint?: string;
  tone: "neutral" | "lead" | "runs" | "result";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-2xl p-3",
        tone === "neutral" && "bg-muted/50",
        tone === "lead" && "bg-violet-50 dark:bg-violet-950/30",
        tone === "runs" && "bg-blue-50 dark:bg-blue-950/30",
        tone === "result" && "bg-green-50 dark:bg-green-950/30",
        className,
      )}
    >
      <div className="text-[11px] font-bold uppercase leading-4 tracking-wider text-foreground/80">
        {title}
        {hint ? <div className="font-normal normal-case tracking-normal text-muted-foreground">{hint}</div> : null}
      </div>
      <div className="flex flex-1 flex-col justify-center gap-3">{children}</div>
    </section>
  );
}

/** Horizontal arrow between lanes on wide screens, downward arrow when lanes stack. */
function LaneArrow() {
  return (
    <div className="flex shrink-0 items-center justify-center text-muted-foreground/60" aria-hidden="true">
      <ArrowRight className="hidden h-4 w-4 xl:block" />
      <ArrowDown className="h-4 w-4 xl:hidden" />
    </div>
  );
}

function NodeCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex items-start gap-2.5 rounded-xl border bg-card px-3.5 py-3 text-[13px] leading-[18px]", className)}>
      {children}
    </div>
  );
}

export function WorkflowAgentMapDialog({
  workflow,
  open,
  onOpenChange,
  view = "map",
  onViewChange,
  issueLinkState,
  assigneeName,
  projectName,
}: {
  workflow: AgentMapWorkflow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view?: WorkflowView;
  onViewChange?: (view: WorkflowView) => void;
  issueLinkState: unknown;
  assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
  projectName: (projectId: string | null) => string | null;
}) {
  const layout = workflow ? buildAgentMapLayout(workflow) : null;
  const runIssues = layout?.rows.map((row) => row.run.issue) ?? [];

  // Outputs are what each run attached or produced (same data as the issue's Output tab).
  const attachmentQueries = useQueries({
    queries: runIssues.map((issue) => ({
      queryKey: queryKeys.issues.attachments(issue.id),
      queryFn: () => issuesApi.listAttachments(issue.id),
      enabled: open,
      staleTime: 30_000,
    })),
  });
  const workProductQueries = useQueries({
    queries: runIssues.map((issue) => ({
      queryKey: queryKeys.issues.workProducts(issue.id),
      queryFn: () => issuesApi.listWorkProducts(issue.id),
      enabled: open,
      staleTime: 30_000,
    })),
  });

  if (!workflow || !layout) return null;

  const root = workflow.root;
  const owner = root ? assigneeName(root) : null;
  const project = projectName(root?.projectId ?? null);
  const outputsByRun = layout.rows.map((row, index) =>
    toRunOutputs(row.run.issue.id, attachmentQueries[index]?.data, workProductQueries[index]?.data),
  );
  const outputsLoading = attachmentQueries.some((query) => query.isLoading)
    || workProductQueries.some((query) => query.isLoading);
  const totalOutputs = outputsByRun.reduce((count, outputs) => count + outputs.length, 0);
  const failedRuns = layout.rows.filter((row) => isEarlierAttemptStatus(row.run.status)).length;
  const closed = workflow.status === "done" || workflow.status === "cancelled";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[min(1600px,calc(100%-2rem))]">
        <div className="flex flex-col gap-1.5 pr-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{VIEW_LABELS[view]}</div>
            {onViewChange ? (
              <nav aria-label="Switch view" className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5">
                {(Object.keys(VIEW_LABELS) as WorkflowView[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-current={option === view ? "page" : undefined}
                    onClick={() => onViewChange(option)}
                    className={cn(
                      "min-h-8 rounded-md px-3 text-[13px] font-medium text-muted-foreground transition-colors",
                      option === view ? "bg-background text-foreground shadow-sm" : "hover:text-foreground",
                    )}
                  >
                    {VIEW_LABELS[option]}
                  </button>
                ))}
              </nav>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <WorkUpdateStatusChip status={workflow.status} withDot />
            {root ? (
              <span className="font-mono text-xs text-muted-foreground">{root.identifier ?? root.id.slice(0, 8)}</span>
            ) : null}
            <DialogTitle className="text-xl font-bold tracking-tight">{root?.title ?? "Parent task"}</DialogTitle>
          </div>
          <DialogDescription>
            {view === "timeline"
              ? "Each lane is an agent, each block a run, placed by when it started and finished."
              : "Who was called, what each run did, and what came back."}
            {project ? ` ${project} ·` : ""} updated {timeAgo(new Date(workflow.latestActivityAt))}
          </DialogDescription>
        </div>

        {view === "timeline" ? (
          <WorkflowTimeline
            workflow={workflow}
            outputs={outputsByRun.flat()}
            outputsLoading={outputsLoading}
            issueLinkState={issueLinkState}
            assigneeName={assigneeName}
          />
        ) : (
        <>
        <div className="flex flex-col gap-2 xl:flex-row xl:items-stretch">
          <Lane title="Task in" tone="neutral" className="xl:w-[180px] xl:shrink-0">
            {root ? (
              <NodeCard className="border-border">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold tracking-wider text-muted-foreground">TASK</div>
                  <IssueLink issue={root} issueLinkState={issueLinkState} className="font-semibold hover:underline">
                    {root.title}
                  </IssueLink>
                  <div className="font-mono text-xs text-muted-foreground">{root.identifier ?? root.id.slice(0, 8)}</div>
                </div>
              </NodeCard>
            ) : null}
          </Lane>
          <LaneArrow />
          <Lane title="Lead" hint="orchestrator" tone="lead" className="xl:w-[200px] xl:shrink-0">
            <NodeCard className="border-violet-300 dark:border-violet-800">
              <AgentBadge name={owner ?? "Unassigned"} you={owner === "You"} />
              <div className="flex min-w-0 flex-col gap-1">
                <b>{owner ?? "Unassigned"}</b>
                <span className="text-muted-foreground">
                  {workflow.runs.length > 0
                    ? `Delegated ${workflow.runs.length} ${workflow.runs.length === 1 ? "run" : "runs"}`
                    : "Handled it directly"}
                  {layout.retryCount > 0
                    ? `; retried after ${failedRuns} ${failedRuns === 1 ? "failure" : "failures"}`
                    : ""}
                </span>
                <span><WorkUpdateStatusChip status={workflow.status} withDot /></span>
              </div>
            </NodeCard>
          </Lane>
          <LaneArrow />
          <Lane
            title="Runs → outputs"
            hint={`${layout.agentCount} ${layout.agentCount === 1 ? "agent" : "agents"} · ${layout.rows.length} ${layout.rows.length === 1 ? "run" : "runs"} · ${outputsLoading ? "loading outputs…" : `${totalOutputs} ${totalOutputs === 1 ? "output" : "outputs"}`}`}
            tone="runs"
            className="min-w-0 flex-1"
          >
            <ol className="flex flex-col">
              {layout.rows.map((row, index) => {
                const { run } = row;
                const name = assigneeName(run.issue) ?? "Unassigned";
                const unfinished = isEarlierAttemptStatus(run.status);
                const outputs = outputsByRun[index] ?? [];
                return (
                  <li key={run.issue.id} className="flex flex-col">
                    {row.retryOfPrevious ? (
                      <div className="flex items-center gap-2 py-1 pl-6 text-xs font-medium text-red-700 dark:text-red-400">
                        <span className="h-5 border-l-2 border-dashed border-red-400" aria-hidden="true" />
                        retry
                      </div>
                    ) : index > 0 ? (
                      <div className="h-3" aria-hidden="true" />
                    ) : null}
                    <div className="flex flex-col gap-2 md:flex-row md:items-center">
                      <NodeCard
                        className={cn(
                          "md:w-[300px] md:shrink-0",
                          unfinished
                            ? "border-dashed border-red-400 bg-red-50/70 dark:bg-red-950/20"
                            : run.status === "done"
                              ? "border-green-300 dark:border-green-800"
                              : "border-border",
                        )}
                      >
                        <AgentBadge name={name} you={name === "You"} />
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-x-1.5">
                            <b>{name}</b>
                            <span className="font-mono text-xs text-muted-foreground">
                              {run.issue.identifier ?? run.issue.id.slice(0, 8)}
                            </span>
                            {run.viaRoutine ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <Webhook className="h-3 w-3" aria-hidden="true" />
                                routine
                              </span>
                            ) : null}
                          </div>
                          <IssueLink issue={run.issue} issueLinkState={issueLinkState} className="hover:underline">
                            {run.issue.title}
                          </IssueLink>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <WorkUpdateStatusChip status={run.status} withDot />
                            <span className="text-muted-foreground">
                              {timeAgo(new Date(workUpdateActivityAt(run.issue)))}
                              {unfinished && outputs.length === 0 && !outputsLoading ? " · no output" : ""}
                            </span>
                          </div>
                        </div>
                      </NodeCard>
                      {outputs.length > 0 ? (
                        <>
                          <ArrowRight className="hidden h-4 w-4 shrink-0 text-muted-foreground/60 md:block" aria-hidden="true" />
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            {outputs.slice(0, 3).map((output) => (
                              <OutputCard key={output.key} output={output} from={run.issue} owner={owner} />
                            ))}
                            {outputs.length > 3 ? (
                              <IssueLink
                                issue={run.issue}
                                issueLinkState={issueLinkState}
                                className="pl-1 text-xs text-muted-foreground hover:underline"
                              >
                                +{outputs.length - 3} more outputs
                              </IssueLink>
                            ) : null}
                          </div>
                        </>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Lane>
          <LaneArrow />
          <Lane title="Result" tone="result" className="xl:w-[200px] xl:shrink-0">
            <NodeCard className={closed ? "border-green-300 dark:border-green-800" : "border-border"}>
              <AgentBadge name={owner ?? "Result"} you={owner === "You"} />
              <div className="flex min-w-0 flex-col gap-1">
                <b>Result</b>
                <span className="text-muted-foreground">
                  {closed
                    ? `${root?.identifier ?? "The task"} is ${workflow.status === "done" ? "done" : "cancelled"}`
                    : `${owner ?? "The lead"} holds ${totalOutputs} ${totalOutputs === 1 ? "output" : "outputs"}; ${root?.identifier ?? "the task"} is still open`}
                </span>
                <span><WorkUpdateStatusChip status={workflow.status} withDot /></span>
              </div>
            </NodeCard>
          </Lane>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted-foreground">
          <LegendSwatch className="border-green-300 dark:border-green-800" label="Finished run" />
          <LegendSwatch className="border-dashed border-red-400 bg-red-50 dark:bg-red-950/30" label="Failed run" />
          <span className="inline-flex items-center gap-2"><ArrowRight className="h-4 w-4" aria-hidden="true" />Handoff</span>
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-2 border-dashed border-red-400" aria-hidden="true" />Retry
          </span>
          <span className="inline-flex items-center gap-2"><FileText className="h-4 w-4" aria-hidden="true" />Document</span>
          <span className="inline-flex items-center gap-2"><Link2 className="h-4 w-4" aria-hidden="true" />Link</span>
          <span className="sm:ml-auto">Select any run to open its task, transcript and output</span>
        </div>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function OutputCard({ output, from, owner }: { output: RunOutput; from: Issue; owner: string | null }) {
  const Icon = output.kind === "link" ? Link2 : FileText;
  const body = (
    <>
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0">
        <b className="block truncate">{output.title}</b>
        <span className="text-xs text-muted-foreground">
          from {from.identifier ?? from.id.slice(0, 8)}
          {owner ? ` · to ${owner}` : ""}
        </span>
      </span>
    </>
  );
  const className = "flex items-start gap-2 rounded-xl border border-border bg-card px-3 py-2 text-[13px] no-underline text-inherit";
  return output.href ? (
    <a href={output.href} target="_blank" rel="noreferrer" className={cn(className, "hover:border-foreground/30")}>
      {body}
    </a>
  ) : (
    <div className={className}>{body}</div>
  );
}

function LegendSwatch({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={cn("h-[18px] w-7 rounded-md border-[1.5px] bg-card", className)} aria-hidden="true" />
      {label}
    </span>
  );
}
