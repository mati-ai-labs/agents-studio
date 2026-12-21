import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { Issue } from "@paperclipai/shared";
import { ArrowRight, ChartGantt, ChevronRight, Network, Webhook, X } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import {
  createIssueDetailPath,
  rememberIssueDetailLocationState,
  withIssueDetailHeaderSeed,
} from "../lib/issueDetailBreadcrumb";
import type { InboxWorkItem } from "../lib/inbox";
import { getInboxWorkItemKey } from "../lib/inbox";
import { timeAgo } from "../lib/timeAgo";
import { cn } from "../lib/utils";
import {
  isEarlierAttemptStatus,
  summarizeWorkflowRuns,
  workUpdateActivityAt,
  type WorkUpdateRun,
  type WorkUpdateStatus,
  type WorkUpdateStatusFilter,
  type WorkUpdateWorkflow,
  type WorkUpdatesView,
} from "../lib/work-updates";
import { deriveInitials } from "./Identity";
import { WorkflowAgentMapDialog, type WorkflowView } from "./WorkflowAgentMapDialog";

const STATUS_META: Record<WorkUpdateStatus, { label: string; chip: string; bar: string }> = {
  waiting: {
    label: "Waiting on you",
    chip: "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300",
    bar: "bg-amber-500",
  },
  running: {
    label: "Running",
    chip: "bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-300",
    bar: "bg-violet-500",
  },
  failed: {
    label: "Blocked",
    chip: "bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-300",
    bar: "bg-red-400",
  },
  review: {
    label: "In review",
    chip: "bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-300",
    bar: "bg-sky-500",
  },
  todo: {
    label: "To do",
    chip: "bg-muted text-muted-foreground",
    bar: "bg-muted-foreground/30",
  },
  done: {
    label: "Done",
    chip: "bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-300",
    bar: "bg-green-500",
  },
  cancelled: {
    label: "Cancelled",
    chip: "bg-muted text-muted-foreground",
    bar: "bg-muted-foreground/20",
  },
};

const STATUS_FILTERS: Array<{ value: WorkUpdateStatusFilter; label: string; className: string }> = [
  {
    value: "needs_you",
    label: "Needs you",
    className: "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  },
  {
    value: "running",
    label: "Running",
    className: "border-violet-200 bg-violet-100 text-violet-800 dark:border-violet-800 dark:bg-violet-900/40 dark:text-violet-300",
  },
  {
    value: "failed",
    label: "Failed",
    className: "border-red-200 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-900/40 dark:text-red-300",
  },
  {
    value: "done",
    label: "Done",
    className: "border-green-200 bg-green-100 text-green-800 dark:border-green-800 dark:bg-green-900/40 dark:text-green-300",
  },
];

/** Runs collapsed behind "Show earlier attempts" when a workflow also has other runs. */
const isEarlierAttempt = (run: WorkUpdateRun) => isEarlierAttemptStatus(run.status);

type AgentMapTarget = Pick<WorkUpdateWorkflow, "root" | "runs" | "status" | "latestActivityAt">;

const VIEW_BUTTONS: Record<WorkflowView, { label: string; short: string; title: string; icon: typeof Network }> = {
  map: {
    label: "Agent map",
    short: "Map",
    title: "Open the agent map: who was called, what each run did, and what came back",
    icon: Network,
  },
  timeline: {
    label: "Timeline",
    short: "Timeline",
    title: "Open the timeline: each agent's runs placed by when they started and finished",
    icon: ChartGantt,
  },
};

/** "Agent map" and "Timeline" buttons that open the task dialog on that view. */
function TaskViewButtons({ onOpen, compact = false }: { onOpen: (view: WorkflowView) => void; compact?: boolean }) {
  return (
    <span className="inline-flex shrink-0 gap-1.5">
      {(Object.keys(VIEW_BUTTONS) as WorkflowView[]).map((view) => (
        <TaskViewButton key={view} view={view} compact={compact} onClick={() => onOpen(view)} />
      ))}
    </span>
  );
}

function TaskViewButton({ view, onClick, compact = false }: {
  view: WorkflowView;
  onClick: () => void;
  compact?: boolean;
}) {
  const { label, short, title, icon: Icon } = VIEW_BUTTONS[view];
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn("h-8 shrink-0 gap-1.5", compact && "h-7 px-2 text-xs")}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      title={title}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {compact ? short : label}
    </Button>
  );
}

export function WorkUpdateStatusChip({
  status,
  label,
  withDot = false,
}: {
  status: WorkUpdateStatus;
  label?: string;
  withDot?: boolean;
}) {
  const meta = STATUS_META[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        meta.chip,
      )}
    >
      {withDot ? <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
      {label ?? meta.label}
    </span>
  );
}

function UnreadDot({ visible }: { visible: boolean }) {
  return visible ? (
    <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600 dark:bg-blue-400" title="Unread" />
  ) : (
    <span className="w-2 shrink-0" aria-hidden="true" />
  );
}

function IssueIdentifier({ issue }: { issue: Pick<Issue, "id" | "identifier"> }) {
  return (
    <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">
      {issue.identifier ?? issue.id.slice(0, 8)}
    </span>
  );
}

function RoutineTag() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground"
      title="Created by a routine this workflow triggered through its webhook"
    >
      <Webhook className="h-3 w-3" aria-hidden="true" />
      Routine
    </span>
  );
}

function AssigneeTag({ name, you = false }: { name: string; you?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground sm:text-[13px]">
      <span
        className={cn(
          "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold",
          you ? "bg-foreground text-background" : "bg-muted text-foreground",
        )}
        aria-hidden="true"
      >
        {deriveInitials(name)}
      </span>
      <span className="truncate">{name}</span>
    </span>
  );
}

export function IssueLink({
  issue,
  issueLinkState,
  className,
  style,
  children,
}: {
  issue: Issue;
  issueLinkState: unknown;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const issuePathId = issue.identifier ?? issue.id;
  const detailState = withIssueDetailHeaderSeed(issueLinkState, issue);
  return (
    <Link
      to={createIssueDetailPath(issuePathId)}
      state={detailState}
      disableIssueQuicklook
      issuePrefetch={issue}
      data-inbox-issue-link
      onClickCapture={() => rememberIssueDetailLocationState(issuePathId, detailState)}
      className={cn("no-underline text-inherit", className)}
      style={style}
    >
      {children}
    </Link>
  );
}

export interface WorkUpdatesInboxViewProps {
  view: WorkUpdatesView;
  statusFilter: WorkUpdateStatusFilter | null;
  onStatusFilterChange: (filter: WorkUpdateStatusFilter | null) => void;
  issueLinkState: unknown;
  currentUserId: string | null;
  agentName: (agentId: string | null) => string | null;
  projectName: (projectId: string | null) => string | null;
  renderNeedsYouItem: (item: InboxWorkItem) => ReactNode;
  onMarkIssuesRead: (issueIds: string[]) => void;
}

export function WorkUpdatesInboxView({
  view,
  statusFilter,
  onStatusFilterChange,
  issueLinkState,
  currentUserId,
  agentName,
  projectName,
  renderNeedsYouItem,
  onMarkIssuesRead,
}: WorkUpdatesInboxViewProps) {
  const [selectedWorkflowKey, setSelectedWorkflowKey] = useState<string | null>(null);
  const [panelClosed, setPanelClosed] = useState(false);
  const [taskView, setTaskView] = useState<{ target: AgentMapTarget; view: WorkflowView } | null>(null);
  const selectedWorkflow = useMemo(
    () => view.workflows.find((workflow) => workflow.key === selectedWorkflowKey) ?? view.workflows[0] ?? null,
    [selectedWorkflowKey, view.workflows],
  );

  const assigneeName = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => {
    if (issue.assigneeAgentId) return agentName(issue.assigneeAgentId) ?? "Agent";
    if (issue.assigneeUserId) return issue.assigneeUserId === currentUserId ? "You" : "Board member";
    return null;
  };

  const isEmpty = view.needsYou.length === 0 && view.workflows.length === 0 && view.singleRuns.length === 0;
  const showPanel = !!selectedWorkflow && !panelClosed;

  return (
    <div className="space-y-5">
      <div
        className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
        role="group"
        aria-label="Filter by status"
      >
        {STATUS_FILTERS.map((filter) => {
          const active = statusFilter === filter.value;
          return (
            <button
              key={filter.value}
              type="button"
              aria-pressed={active}
              onClick={() => onStatusFilterChange(active ? null : filter.value)}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-opacity",
                filter.className,
                statusFilter && !active && "opacity-50 hover:opacity-80",
                active && "ring-2 ring-ring/40",
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
              {filter.label}
            </button>
          );
        })}
        {statusFilter ? (
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => onStatusFilterChange(null)}>
            Clear
          </Button>
        ) : null}
      </div>

      {isEmpty ? (
        <p className="py-10 text-center text-sm text-muted-foreground">No work updates match this status.</p>
      ) : (
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-7">
            {view.needsYou.length > 0 ? (
              <section className="flex flex-col gap-3" aria-labelledby="work-updates-needs-you">
                <SectionHeading id="work-updates-needs-you" title="Needs you" hint="Approvals, failed runs and tasks waiting on you" />
                <div className="flex flex-col gap-3">
                  {view.needsYou.map((item) => (
                    <div
                      key={getInboxWorkItemKey(item)}
                      className={cn(
                        "overflow-hidden rounded-xl border bg-card",
                        item.kind === "failed_run"
                          ? "border-red-200 dark:border-red-900"
                          : "border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/20",
                      )}
                    >
                      {renderNeedsYouItem(item)}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {view.workflows.length > 0 ? (
              <section className="flex flex-col gap-3" aria-labelledby="work-updates-workflows">
                <SectionHeading id="work-updates-workflows" title="Workflows" hint="A parent task and every agent it pulled in" />
                {view.workflows.map((workflow) => (
                  <WorkflowCard
                    key={workflow.key}
                    workflow={workflow}
                    selected={showPanel && selectedWorkflow?.key === workflow.key}
                    onSelect={() => {
                      setSelectedWorkflowKey(workflow.key);
                      setPanelClosed(false);
                    }}
                    onOpenView={(view) => setTaskView({ target: workflow, view })}
                    issueLinkState={issueLinkState}
                    assigneeName={assigneeName}
                    projectName={projectName}
                  />
                ))}
              </section>
            ) : null}

            {view.singleRuns.length > 0 ? (
              <section className="flex flex-col gap-3" aria-labelledby="work-updates-single">
                <SectionHeading id="work-updates-single" title="Single-agent runs" hint="Tasks one agent handled without a handoff" />
                <div className="overflow-x-auto rounded-xl border border-border bg-card">
                  <table className="w-full min-w-[640px] border-separate border-spacing-0 text-[13px]">
                    <thead>
                      <tr className="bg-muted/40 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <th scope="col" className="w-[46%] border-b border-border px-3.5 py-2.5">Update</th>
                        <th scope="col" className="w-[19%] border-b border-border px-3.5 py-2.5">Agent</th>
                        <th scope="col" className="w-[15%] border-b border-border px-3.5 py-2.5">Project</th>
                        <th scope="col" className="w-[11%] border-b border-border px-3.5 py-2.5">Status</th>
                        <th scope="col" className="w-[9%] border-b border-border px-3.5 py-2.5 text-right">When</th>
                        <th scope="col" className="w-[1%] border-b border-border px-3.5 py-2.5">
                          <span className="sr-only">Agent map</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.singleRuns.map(({ issue, status }) => {
                        const name = assigneeName(issue);
                        return (
                          <tr key={issue.id} className="group transition-colors hover:bg-accent/50 [&:last-child>*]:border-b-0">
                            <th scope="row" className="border-b border-border/60 px-3.5 py-3 text-left font-normal">
                              <IssueLink issue={issue} issueLinkState={issueLinkState} className="flex min-w-0 items-center gap-2.5">
                                <UnreadDot visible={!!issue.isUnreadForMe} />
                                <IssueIdentifier issue={issue} />
                                <span className={cn("truncate", issue.isUnreadForMe && "font-semibold")}>{issue.title}</span>
                              </IssueLink>
                            </th>
                            <td className="border-b border-border/60 px-3.5 py-3">
                              {name ? <AssigneeTag name={name} you={name === "You"} /> : <span className="text-muted-foreground">Unassigned</span>}
                            </td>
                            <td className="border-b border-border/60 px-3.5 py-3 text-muted-foreground">
                              {projectName(issue.projectId) ?? "No project"}
                            </td>
                            <td className="border-b border-border/60 px-3.5 py-3">
                              <WorkUpdateStatusChip status={status} />
                            </td>
                            <td className="whitespace-nowrap border-b border-border/60 px-3.5 py-3 text-right text-muted-foreground">
                              {timeAgo(new Date(workUpdateActivityAt(issue)))}
                            </td>
                            <td className="border-b border-border/60 px-3.5 py-3">
                              <TaskViewButtons
                                compact
                                onOpen={(view) =>
                                  setTaskView({
                                    target: { root: issue, runs: [], status, latestActivityAt: workUpdateActivityAt(issue) },
                                    view,
                                  })}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </div>

          {showPanel && selectedWorkflow ? (
            <HandoffPanel
              workflow={selectedWorkflow}
              issueLinkState={issueLinkState}
              assigneeName={assigneeName}
              projectName={projectName}
              onClose={() => setPanelClosed(true)}
              onMarkRead={onMarkIssuesRead}
              onOpenView={(view) => setTaskView({ target: selectedWorkflow, view })}
            />
          ) : null}
        </div>
      )}

      <WorkflowAgentMapDialog
        workflow={taskView?.target ?? null}
        open={!!taskView}
        onOpenChange={(open) => {
          if (!open) setTaskView(null);
        }}
        view={taskView?.view ?? "map"}
        onViewChange={(view) => setTaskView((current) => (current ? { ...current, view } : current))}
        issueLinkState={issueLinkState}
        assigneeName={assigneeName}
        projectName={projectName}
      />
    </div>
  );
}

function SectionHeading({ id, title, hint }: { id: string; title: string; hint: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <h2 id={id} className="text-base font-semibold">{title}</h2>
      <span className="text-[13px] text-muted-foreground">{hint}</span>
    </div>
  );
}

/** Ordered, de-duplicated assignee chain: root owner → each agent it handed off to. */
function useAssigneeChain(
  workflow: WorkUpdateWorkflow,
  assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null,
) {
  return useMemo(() => {
    const chain: Array<{ name: string; count: number }> = [];
    const seen = new Map<string, { name: string; count: number }>();
    const add = (name: string | null, countRun: boolean) => {
      if (!name) return;
      const existing = seen.get(name);
      if (existing) {
        if (countRun) existing.count += 1;
        return;
      }
      const entry = { name, count: countRun ? 1 : 0 };
      seen.set(name, entry);
      chain.push(entry);
    };
    if (workflow.root) add(assigneeName(workflow.root), false);
    for (const run of workflow.runs) add(assigneeName(run.issue), true);
    return chain;
  }, [assigneeName, workflow]);
}

function WorkflowCard({
  workflow,
  selected,
  onSelect,
  onOpenView,
  issueLinkState,
  assigneeName,
  projectName,
}: {
  workflow: WorkUpdateWorkflow;
  selected: boolean;
  onSelect: () => void;
  onOpenView: (view: WorkflowView) => void;
  issueLinkState: unknown;
  assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
  projectName: (projectId: string | null) => string | null;
}) {
  const [showEarlier, setShowEarlier] = useState(false);
  const chain = useAssigneeChain(workflow, assigneeName);
  const earlierRuns = workflow.runs.filter(isEarlierAttempt);
  const collapseEarlier = earlierRuns.length > 0 && earlierRuns.length < workflow.runs.length && !showEarlier;
  const visibleRuns = collapseEarlier ? workflow.runs.filter((run) => !isEarlierAttempt(run)) : workflow.runs;
  const root = workflow.root;
  const project = projectName(root?.projectId ?? workflow.runs[0]?.issue.projectId ?? null);

  return (
    <article
      onClick={onSelect}
      className={cn(
        "flex cursor-pointer flex-col gap-3.5 rounded-xl border bg-card p-4 transition-shadow sm:p-[18px]",
        selected ? "border-primary/60 ring-[3px] ring-primary/15" : "border-border hover:border-foreground/20",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <WorkUpdateStatusChip status={workflow.status} withDot />
            {workflow.counts.waiting > 0 && workflow.status !== "waiting" ? (
              <WorkUpdateStatusChip status="waiting" label={`${workflow.counts.waiting} waiting on you`} />
            ) : null}
            {root ? <IssueIdentifier issue={root} /> : null}
            {project ? <span className="text-[13px] text-muted-foreground">{project}</span> : null}
          </div>
          {root ? (
            <IssueLink
              issue={root}
              issueLinkState={issueLinkState}
              className="text-base font-semibold hover:underline"
            >
              {root.title}
            </IssueLink>
          ) : (
            <span className="text-base font-semibold text-muted-foreground">Parent task</span>
          )}
        </div>
        <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground">
          {workflow.unreadCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-blue-700 dark:text-blue-400">
              <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
              {workflow.unreadCount} new
            </span>
          ) : null}
          <span>Updated {timeAgo(new Date(workflow.latestActivityAt))}</span>
          <TaskViewButtons onOpen={onOpenView} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        {chain.map((entry, index) => (
          <span key={entry.name} className="inline-flex items-center gap-2">
            {index > 0 ? <ArrowRight className="h-3.5 w-3.5 text-muted-foreground/60" aria-hidden="true" /> : null}
            <AssigneeTag name={entry.count > 1 ? `${entry.name} ×${entry.count}` : entry.name} you={entry.name === "You"} />
          </span>
        ))}
        <span className="ml-auto text-muted-foreground">{summarizeWorkflowRuns(workflow.counts, workflow.runs.length)}</span>
      </div>

      <div
        className="flex gap-1"
        role="img"
        aria-label={`Runs in order: ${workflow.runs.map((run) => STATUS_META[run.status].label.toLowerCase()).join(", ")}`}
      >
        {workflow.runs.map((run) => (
          <div key={run.issue.id} className={cn("h-1.5 flex-1 rounded-full", STATUS_META[run.status].bar)} />
        ))}
      </div>

      <div className="flex flex-col border-t border-border/60">
        {visibleRuns.map((run) => (
          <IssueLink
            key={run.issue.id}
            issue={run.issue}
            issueLinkState={issueLinkState}
            className={cn(
              "flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 py-2.5 last:border-b-0 hover:bg-accent/40",
              run.depth > 0 && "pl-7",
            )}
          >
            <UnreadDot visible={!!run.issue.isUnreadForMe} />
            <WorkUpdateStatusChip status={run.status} />
            <IssueIdentifier issue={run.issue} />
            {run.viaRoutine ? <RoutineTag /> : null}
            <span className="min-w-0 flex-[1_1_240px] truncate text-sm">{run.issue.title}</span>
            {assigneeName(run.issue) ? (
              <AssigneeTag name={assigneeName(run.issue)!} you={assigneeName(run.issue) === "You"} />
            ) : null}
            <span className="w-14 shrink-0 text-right text-[13px] text-muted-foreground">
              {timeAgo(new Date(workUpdateActivityAt(run.issue)))}
            </span>
          </IssueLink>
        ))}
        {collapseEarlier ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setShowEarlier(true);
            }}
            className="flex min-h-11 items-center gap-2 py-2.5 text-left text-[13px] text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            Show {earlierRuns.length} earlier {earlierRuns.length === 1 ? "attempt" : "attempts"} that didn't finish
            {earlierRuns.slice(0, 3).map((run) => (
              <IssueIdentifier key={run.issue.id} issue={run.issue} />
            ))}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function HandoffPanel({
  workflow,
  issueLinkState,
  assigneeName,
  projectName,
  onClose,
  onMarkRead,
  onOpenView,
}: {
  workflow: WorkUpdateWorkflow;
  issueLinkState: unknown;
  assigneeName: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
  projectName: (projectId: string | null) => string | null;
  onClose: () => void;
  onMarkRead: (issueIds: string[]) => void;
  onOpenView: (view: WorkflowView) => void;
}) {
  const root = workflow.root;
  const owner = root ? assigneeName(root) : null;
  const project = projectName(root?.projectId ?? null);
  const unreadIds = [
    ...(workflow.rootInList && root?.isUnreadForMe ? [root.id] : []),
    ...workflow.runs.filter((run) => run.issue.isUnreadForMe).map((run) => run.issue.id),
  ];
  const ownerOpen = root && workflow.status !== "done" && workflow.status !== "cancelled";

  return (
    <aside
      className="hidden w-[400px] shrink-0 flex-col rounded-xl border border-border bg-card xl:sticky xl:top-4 xl:flex 2xl:w-[460px]"
      aria-labelledby="work-updates-panel-title"
    >
      <div className="flex flex-col gap-2 border-b border-border px-5 pb-3.5 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <WorkUpdateStatusChip status={workflow.status} withDot />
            {root ? <IssueIdentifier issue={root} /> : null}
          </div>
          <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Close panel" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <h2 id="work-updates-panel-title" className="text-lg font-semibold leading-snug">
          {root?.title ?? "Parent task"}
        </h2>
        <div className="flex flex-wrap gap-x-2 text-[13px] text-muted-foreground">
          {owner ? <span>Owner: {owner}</span> : null}
          {project ? <span>· {project}</span> : null}
          <span>· Updated {timeAgo(new Date(workflow.latestActivityAt))}</span>
        </div>
        <div className="mt-1 text-[13px] font-semibold">Handoffs</div>
      </div>

      <ol className="flex max-h-[60vh] flex-col overflow-y-auto px-5 pb-1.5 pt-4">
        {owner ? (
          <HandoffStep name={owner} you={owner === "You"} connector>
            <div className="text-xs font-medium text-muted-foreground">{owner} opened the parent task</div>
            <div className="text-sm font-medium">Framed the goal and handed it out</div>
          </HandoffStep>
        ) : null}
        {workflow.runs.map((run, index) => {
          const name = assigneeName(run.issue) ?? "Unassigned";
          const isLast = index === workflow.runs.length - 1;
          return (
            <HandoffStep key={run.issue.id} name={name} you={name === "You"} connector={!isLast || !!ownerOpen}>
              <div className="text-xs font-medium text-muted-foreground">
                {run.viaRoutine
                  ? `Routine webhook → ${name}`
                  : owner ? `${owner} → ${name}` : name}
              </div>
              <IssueLink issue={run.issue} issueLinkState={issueLinkState} className="text-sm font-medium hover:underline">
                {run.issue.title}
              </IssueLink>
              <div className="flex items-center gap-2">
                <WorkUpdateStatusChip status={run.status} />
                <IssueIdentifier issue={run.issue} />
                <span className="text-xs text-muted-foreground">{timeAgo(new Date(workUpdateActivityAt(run.issue)))}</span>
              </div>
            </HandoffStep>
          );
        })}
        {ownerOpen && owner ? (
          <HandoffStep name={owner} you={owner === "You"} connector={false}>
            <div className="text-xs font-semibold text-violet-700 dark:text-violet-400">
              Back with {owner} · {STATUS_META[workflow.status].label.toLowerCase()}
            </div>
            <div className="text-sm font-medium">
              {workflow.counts.done} {workflow.counts.done === 1 ? "output" : "outputs"} to combine before{" "}
              {root?.identifier ?? "the parent task"} can close
            </div>
          </HandoffStep>
        ) : null}
      </ol>

      <div className="flex flex-wrap gap-2 border-t border-border px-5 pb-[18px] pt-3.5">
        <Button type="button" size="sm" className="gap-1.5" onClick={() => onOpenView("map")}>
          <Network className="h-3.5 w-3.5" aria-hidden="true" />
          Open agent map
        </Button>
        <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => onOpenView("timeline")}>
          <ChartGantt className="h-3.5 w-3.5" aria-hidden="true" />
          Timeline
        </Button>
        {root ? (
          <Button asChild variant="outline" size="sm">
            <IssueLink issue={root} issueLinkState={issueLinkState}>Open task</IssueLink>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={unreadIds.length === 0}
          onClick={() => onMarkRead(unreadIds)}
        >
          Mark read
        </Button>
      </div>
    </aside>
  );
}

function HandoffStep({
  name,
  you,
  connector,
  children,
}: {
  name: string;
  you: boolean;
  connector: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <div className="flex flex-col items-center">
        <span
          className={cn(
            "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold",
            you ? "bg-foreground text-background" : "bg-muted text-foreground",
          )}
          aria-hidden="true"
        >
          {deriveInitials(name)}
        </span>
        {connector ? <div className="my-1 w-0.5 flex-1 bg-border" /> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 pb-[18px]">{children}</div>
    </li>
  );
}
