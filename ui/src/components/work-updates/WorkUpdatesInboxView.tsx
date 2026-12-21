import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { Approval, HeartbeatRun, Issue, JoinRequest } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { approvalLabel } from "../ApprovalPayload";
import { ACTIONABLE_APPROVAL_STATUSES, type InboxTab, type InboxWorkItem } from "../../lib/inbox";
import { getInboxWorkItemKey } from "../../lib/inbox";
import { timeAgo } from "../../lib/timeAgo";
import { cn } from "../../lib/utils";
import {
  isEarlierAttemptStatus,
  summarizeWorkflowRuns,
  workUpdateActivityAt,
  type WorkUpdateRun,
  type WorkUpdateStatusFilter,
  type WorkUpdateWorkflow,
  type WorkUpdatesView,
} from "../../lib/work-updates";
import {
  Avatar,
  DocIcon,
  IssueId,
  IssueLink,
  LinkIcon,
  STATUS_META,
  StatusChip,
  Who,
  issueIdText,
  type AgentLookup,
  type AssigneeName,
} from "./primitives";
import { TaskViewDialog, type TaskView, type TaskViewTarget } from "./TaskViewDialog";
import { useRunOutputs } from "./useRunOutputs";

export interface NeedsYouActions {
  approve: (approvalId: string) => void;
  reject: (approvalId: string) => void;
  approvalPending: boolean;
  approveJoin: (joinRequest: JoinRequest) => void;
  rejectJoin: (joinRequest: JoinRequest) => void;
  joinPending: boolean;
  retryRun: (run: HeartbeatRun) => void;
  isRetrying: (runId: string) => boolean;
  /** Only on tabs where items can be archived. */
  dismiss?: (key: string) => void;
}

export interface WorkUpdatesInboxViewProps {
  view: WorkUpdatesView | null;
  loading: boolean;
  emptyMessage: string;
  tab: InboxTab;
  onTabChange: (tab: InboxTab) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSearchKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  unreadCount: number;
  onMarkAllRead: () => void;
  markAllPending: boolean;
  groupByControl: ReactNode;
  extraFilters?: ReactNode;
  notices?: ReactNode;
  footer?: ReactNode;
  statusFilter: WorkUpdateStatusFilter | null;
  onStatusFilterChange: (filter: WorkUpdateStatusFilter | null) => void;
  issueLinkState: unknown;
  currentUserId: string | null;
  agents: AgentLookup;
  projectName: (projectId: string | null) => string | null;
  issueById: ReadonlyMap<string, Issue>;
  needsYou: NeedsYouActions;
  onMarkIssuesRead: (issueIds: string[]) => void;
}

const SCOPES: Array<{ value: InboxTab; label: string }> = [
  { value: "mine", label: "Mine" },
  { value: "recent", label: "Recent" },
  { value: "unread", label: "Unread" },
  { value: "all", label: "All" },
];

const STATUS_FILTERS: Array<{ value: WorkUpdateStatusFilter; label: string; tone: string }> = [
  { value: "needs_you", label: "Needs you", tone: "amber" },
  { value: "running", label: "Running", tone: "violet" },
  { value: "failed", label: "Failed", tone: "red" },
  { value: "done", label: "Done", tone: "green" },
];

function ChainArrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" strokeWidth="2" aria-hidden="true" className="wu-arrow" style={{ flex: "none" }}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function Dot() {
  return <span aria-hidden="true">·</span>;
}

/** Meta line with "·" separators, skipping empty parts. */
function MetaLine({ parts }: { parts: ReactNode[] }) {
  const visible = parts.filter((part) => part !== null && part !== undefined && part !== false && part !== "");
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] wu-muted">
      {visible.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? <Dot /> : null}
          <span className="min-w-0">{part}</span>
        </Fragment>
      ))}
    </div>
  );
}

function DismissButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Dismiss from work updates"
      title="Dismiss"
      className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 wu-muted"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}

function firstLine(value: string | null | undefined): string | null {
  const line = value?.split("\n").map((part) => part.trim()).find(Boolean);
  return line ? (line.length > 120 ? `${line.slice(0, 117)}…` : line) : null;
}

function readRunIssueId(run: HeartbeatRun): string | null {
  const context = run.contextSnapshot as Record<string, unknown> | null;
  const id = context?.issueId ?? context?.taskId;
  return typeof id === "string" && id ? id : null;
}

export function WorkUpdatesInboxView(props: WorkUpdatesInboxViewProps) {
  const {
    view,
    loading,
    emptyMessage,
    tab,
    onTabChange,
    searchQuery,
    onSearchChange,
    onSearchKeyDown,
    unreadCount,
    onMarkAllRead,
    markAllPending,
    groupByControl,
    extraFilters,
    notices,
    footer,
    statusFilter,
    onStatusFilterChange,
    issueLinkState,
    currentUserId,
    agents,
    projectName,
    issueById,
    needsYou,
    onMarkIssuesRead,
  } = props;
  const [selectedWorkflowKey, setSelectedWorkflowKey] = useState<string | null>(null);
  const [panelClosed, setPanelClosed] = useState(false);
  const [taskView, setTaskView] = useState<{ target: TaskViewTarget; view: TaskView } | null>(null);

  const workflows = view?.workflows ?? [];
  const selectedWorkflow = useMemo(
    () => workflows.find((workflow) => workflow.key === selectedWorkflowKey) ?? workflows[0] ?? null,
    [selectedWorkflowKey, workflows],
  );

  const assigneeName: AssigneeName = (issue) => {
    if (issue.assigneeAgentId) return agents.name(issue.assigneeAgentId) ?? "Agent";
    if (issue.assigneeUserId) return issue.assigneeUserId === currentUserId ? "You" : "Board member";
    return null;
  };
  const assigneeKey = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) =>
    issue.assigneeAgentId ?? issue.assigneeUserId ?? null;

  const isEmpty = !!view && view.needsYou.length === 0 && view.workflows.length === 0 && view.singleRuns.length === 0;
  const showPanel = !!selectedWorkflow && !panelClosed;

  return (
    <div className="wu -mx-4 -my-4 min-h-full px-4 py-4 sm:-mx-6 sm:px-6 sm:py-7 lg:px-8">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-[22px]">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex max-w-[640px] flex-col gap-1">
            <div className="wu-eyebrow">Agent Studio</div>
            <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Work updates</h1>
            <p className="m-0 wu-muted">
              Every agent run, grouped by the workflow it belongs to: who handed off to whom, what came back, and what
              is waiting on you.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="wu-search w-full sm:w-[240px]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="wu-muted">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <span className="sr-only">Search work updates</span>
              <input
                type="search"
                placeholder="Search tasks, agents, outputs…"
                value={searchQuery}
                onChange={(event) => onSearchChange(event.target.value)}
                onKeyDown={onSearchKeyDown}
                data-page-search-target="true"
              />
            </label>
            <button type="button" className="wu-btn" onClick={onMarkAllRead} disabled={unreadCount === 0 || markAllPending}>
              {markAllPending ? "Marking…" : "Mark all as read"}
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-3 pb-3" style={{ borderBottom: "1px solid var(--wu-border)" }}>
          <div className="wu-scope flex flex-wrap gap-1" role="group" aria-label="Scope">
            {SCOPES.map((scope) => (
              <button key={scope.value} type="button" aria-pressed={tab === scope.value} onClick={() => onTabChange(scope.value)}>
                {scope.label}
              </button>
            ))}
          </div>
          <div
            className={cn("flex flex-wrap items-center gap-2", statusFilter && "wu-filters-active")}
            role="group"
            aria-label="Filter by status"
          >
            {STATUS_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className="wu-chip wu-filter"
                data-tone={filter.tone}
                aria-pressed={statusFilter === filter.value}
                onClick={() => onStatusFilterChange(statusFilter === filter.value ? null : filter.value)}
              >
                <span className="wu-dot" />
                {filter.label}
              </button>
            ))}
            <span className="mx-1 h-6 w-px" style={{ background: "var(--wu-border)" }} aria-hidden="true" />
            {groupByControl}
          </div>
        </div>

        {extraFilters}
        {notices}

        {loading && !view ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            {[0, 1, 2].map((index) => (
              <div key={index} className="wu-card h-[120px] animate-pulse" />
            ))}
          </div>
        ) : isEmpty || !view ? (
          <div className="wu-card px-6 py-12 text-center wu-muted">{emptyMessage}</div>
        ) : (
          <div className="flex flex-wrap items-start gap-6">
            <main className="flex min-w-0 flex-col gap-7" style={{ flex: "999 1 560px" }}>
              {view.needsYou.length > 0 ? (
                <section className="flex flex-col gap-3" aria-labelledby="wu-needs">
                  <SectionHeading id="wu-needs" title="Needs you" hint="Approvals and failed runs that stopped a workflow" />
                  {view.needsYou.map((item) => (
                    <NeedsYouCard
                      key={getInboxWorkItemKey(item)}
                      item={item}
                      actions={needsYou}
                      agents={agents}
                      projectName={projectName}
                      issueById={issueById}
                      issueLinkState={issueLinkState}
                    />
                  ))}
                </section>
              ) : null}

              {view.workflows.length > 0 ? (
                <section className="flex flex-col gap-3" aria-labelledby="wu-flows">
                  <SectionHeading id="wu-flows" title="Workflows" hint="A parent task and every agent it pulled in" />
                  {view.workflows.map((workflow) => (
                    <WorkflowCard
                      key={workflow.key}
                      workflow={workflow}
                      selected={showPanel && selectedWorkflow?.key === workflow.key}
                      onSelect={() => {
                        setSelectedWorkflowKey(workflow.key);
                        setPanelClosed(false);
                      }}
                      onOpenView={(nextView) => setTaskView({ target: workflow, view: nextView })}
                      issueLinkState={issueLinkState}
                      assigneeName={assigneeName}
                      assigneeKey={assigneeKey}
                      projectName={projectName}
                    />
                  ))}
                </section>
              ) : null}

              {view.singleRuns.length > 0 ? (
                <section className="flex flex-col gap-3" aria-labelledby="wu-single">
                  <SectionHeading id="wu-single" title="Single-agent runs" hint="Tasks one agent handled without a handoff" />
                  <div className="overflow-x-auto">
                    <table className="wu-table" style={{ minWidth: 720 }}>
                      <thead>
                        <tr>
                          <th scope="col" style={{ width: "44%" }}>Update</th>
                          <th scope="col" style={{ width: "18%" }}>Agent</th>
                          <th scope="col" style={{ width: "14%" }}>Project</th>
                          <th scope="col" style={{ width: "10%" }}>Status</th>
                          <th scope="col" style={{ width: "8%", textAlign: "right" }}>When</th>
                          <th scope="col" style={{ width: 92 }}><span className="sr-only">Map and timeline</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.singleRuns.map(({ issue, status }) => {
                          const name = assigneeName(issue);
                          return (
                            <tr key={issue.id}>
                              <th scope="row" style={{ fontWeight: 400 }}>
                                <IssueLink issue={issue} issueLinkState={issueLinkState} className="flex min-w-0 items-center gap-2.5">
                                  {issue.isUnreadForMe ? <span className="wu-new" title="Unread" /> : <span style={{ width: 8, flex: "none" }} />}
                                  <IssueId issue={issue} />
                                  <span className="truncate" style={{ fontWeight: issue.isUnreadForMe ? 600 : 400 }}>{issue.title}</span>
                                </IssueLink>
                              </th>
                              <td>
                                {name ? (
                                  <span className="flex items-center gap-1.5">
                                    <Avatar name={name} colorKey={assigneeKey(issue)} you={name === "You"} />
                                    <span className="truncate">{name}</span>
                                  </span>
                                ) : <span className="wu-muted">Unassigned</span>}
                              </td>
                              <td className="wu-muted">{projectName(issue.projectId) ?? "No project"}</td>
                              <td><StatusChip status={status} /></td>
                              <td className="wu-muted" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                {timeAgo(new Date(workUpdateActivityAt(issue)))}
                              </td>
                              <td>
                                <TaskViewButtons
                                  iconOnly
                                  onOpen={(nextView) =>
                                    setTaskView({
                                      target: { root: issue, runs: [], status, latestActivityAt: workUpdateActivityAt(issue) },
                                      view: nextView,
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
            </main>

            {showPanel && selectedWorkflow ? (
              <HandoffPanel
                workflow={selectedWorkflow}
                issueLinkState={issueLinkState}
                assigneeName={assigneeName}
                assigneeKey={assigneeKey}
                projectName={projectName}
                onClose={() => setPanelClosed(true)}
                onMarkRead={onMarkIssuesRead}
                onOpenView={(nextView) => setTaskView({ target: selectedWorkflow, view: nextView })}
              />
            ) : null}
          </div>
        )}

        {footer}
      </div>

      <TaskViewDialog
        target={taskView?.target ?? null}
        view={taskView?.view ?? "map"}
        onViewChange={(nextView) => setTaskView((current) => (current ? { ...current, view: nextView } : current))}
        onClose={() => setTaskView(null)}
        issueLinkState={issueLinkState}
        assigneeName={assigneeName}
        assigneeKey={assigneeKey}
        agentRole={(issue) => (issue.assigneeAgentId ? agents.role(issue.assigneeAgentId) : null)}
        projectName={projectName}
      />
    </div>
  );
}

function SectionHeading({ id, title, hint }: { id: string; title: string; hint: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <h2 id={id} className="m-0 text-base font-semibold">{title}</h2>
      <span className="text-[13px] wu-muted">{hint}</span>
    </div>
  );
}

const VIEW_BUTTONS: Array<{ view: TaskView; label: string; short: string; title: string; icon: ReactNode }> = [
  {
    view: "map",
    label: "Agent map",
    short: "Map",
    title: "Agent map: who was called, what each run did, and what came back",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="3" y="9" width="6" height="6" rx="1" /><rect x="15" y="3" width="6" height="6" rx="1" /><rect x="15" y="15" width="6" height="6" rx="1" />
        <path d="M9 12h3M12 6v12M12 6h3M12 18h3" />
      </svg>
    ),
  },
  {
    view: "timeline",
    label: "Timeline",
    short: "Timeline",
    title: "Timeline: who handed off to whom, and when",
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M3 4v16h18" /><path d="M7 8h6M10 12h7M8 16h5" />
      </svg>
    ),
  },
];

/** Map / Timeline buttons. `iconOnly` keeps them narrow enough for a table cell. */
function TaskViewButtons({ onOpen, compact = false, iconOnly = false }: {
  onOpen: (view: TaskView) => void;
  compact?: boolean;
  iconOnly?: boolean;
}) {
  return (
    <span className="inline-flex shrink-0 gap-1.5">
      {VIEW_BUTTONS.map((button) => (
        <button
          key={button.view}
          type="button"
          className={cn("wu-btn", (compact || iconOnly) && "wu-btn-sm")}
          style={iconOnly ? { width: 30, padding: 0, justifyContent: "center" } : undefined}
          title={button.title}
          aria-label={iconOnly ? button.label : undefined}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpen(button.view);
          }}
        >
          {button.icon}
          {iconOnly ? null : compact ? button.short : button.label}
        </button>
      ))}
    </span>
  );
}

function NeedsYouCard({
  item,
  actions,
  agents,
  projectName,
  issueById,
  issueLinkState,
}: {
  item: InboxWorkItem;
  actions: NeedsYouActions;
  agents: AgentLookup;
  projectName: (projectId: string | null) => string | null;
  issueById: ReadonlyMap<string, Issue>;
  issueLinkState: unknown;
}) {
  const key = getInboxWorkItemKey(item);
  const failed = item.kind === "failed_run";
  const dismiss = actions.dismiss ? () => actions.dismiss!(key) : null;

  let chips: ReactNode;
  let title: ReactNode;
  let meta: ReactNode[];
  let buttons: ReactNode;

  if (item.kind === "approval") {
    const approval: Approval = item.approval;
    const label = approvalLabel(approval.type, approval.payload as Record<string, unknown> | null);
    const actionable = ACTIONABLE_APPROVAL_STATUSES.has(approval.status) && approval.type !== "budget_override_required";
    chips = (
      <>
        <span className="wu-chip wu-chip-amber"><span className="wu-dot" />{actionable ? "Waiting on you" : approval.status.replace(/_/g, " ")}</span>
        <span className="wu-chip" style={{ background: "var(--wu-surface)", color: "var(--wu-amber-fg)", border: "1px solid var(--wu-amber-line)" }}>
          {approval.type.replace(/_/g, " ")}
        </span>
      </>
    );
    title = label;
    meta = [
      approval.requestedByAgentId ? `Requested by ${agents.name(approval.requestedByAgentId) ?? "an agent"}` : null,
      timeAgo(approval.updatedAt ?? approval.createdAt),
    ];
    buttons = (
      <>
        <Link to={`/approvals/${approval.id}`} className={cn("wu-btn", !actionable && "wu-btn-dark")}>Review request</Link>
        {actionable ? (
          <>
            <button type="button" className="wu-btn wu-btn-dark" disabled={actions.approvalPending} onClick={() => actions.approve(approval.id)}>Approve</button>
            <button type="button" className="wu-btn" disabled={actions.approvalPending} onClick={() => actions.reject(approval.id)}>Reject</button>
          </>
        ) : null}
      </>
    );
  } else if (item.kind === "failed_run") {
    const run = item.run;
    const issueId = readRunIssueId(run);
    const issue = issueId ? issueById.get(issueId) ?? null : null;
    const parent = issue?.parentId ? issueById.get(issue.parentId) ?? null : null;
    const agentName = agents.name(run.agentId) ?? "Agent";
    const retrying = actions.isRetrying(run.id);
    chips = (
      <>
        <span className="wu-chip wu-chip-red"><span className="wu-dot" />Failed</span>
        <Who name={agentName} colorKey={run.agentId} />
      </>
    );
    title = issue ? (
      <IssueLink issue={issue} issueLinkState={issueLinkState} className="hover:underline">{issue.title}</IssueLink>
    ) : `${agentName} run failed`;
    meta = [
      issue ? <IssueId issue={issue} /> : null,
      issue ? projectName(issue.projectId) : null,
      parent ? <>Parent <IssueId issue={parent} /> {parent.status === "blocked" ? "is also marked failed" : parent.title}</> : null,
      firstLine(run.error ?? run.errorCode),
      timeAgo(run.createdAt),
    ];
    buttons = (
      <>
        <button type="button" className="wu-btn wu-btn-dark" disabled={retrying} onClick={() => actions.retryRun(run)}>
          {retrying ? "Retrying…" : "Retry run"}
        </button>
        <Link to={`/agents/${run.agentId}/runs/${run.id}`} className="wu-btn">View transcript</Link>
      </>
    );
  } else if (item.kind === "join_request") {
    const joinRequest = item.joinRequest;
    chips = (
      <>
        <span className="wu-chip wu-chip-amber"><span className="wu-dot" />Waiting on you</span>
        <span className="wu-chip" style={{ background: "var(--wu-surface)", color: "var(--wu-amber-fg)", border: "1px solid var(--wu-amber-line)" }}>
          Join request
        </span>
      </>
    );
    title = joinRequest.agentName ? `${joinRequest.agentName} wants to join` : "New join request";
    meta = [firstLine(joinRequest.capabilities), timeAgo(joinRequest.createdAt)];
    buttons = (
      <>
        <button type="button" className="wu-btn wu-btn-dark" disabled={actions.joinPending} onClick={() => actions.approveJoin(joinRequest)}>Approve</button>
        <button type="button" className="wu-btn" disabled={actions.joinPending} onClick={() => actions.rejectJoin(joinRequest)}>Reject</button>
      </>
    );
  } else {
    const issue = item.issue;
    const parent = issue.parentId ? issueById.get(issue.parentId) ?? null : null;
    chips = (
      <>
        <span className="wu-chip wu-chip-amber"><span className="wu-dot" />Waiting on you</span>
        {issue.status === "in_review" ? <span className="wu-chip wu-chip-sky">In review</span> : null}
      </>
    );
    title = issue.title;
    meta = [
      <IssueId issue={issue} />,
      projectName(issue.projectId),
      parent ? <>Raised inside <IssueId issue={parent} /> {parent.title}</> : null,
      timeAgo(new Date(workUpdateActivityAt(issue))),
    ];
    buttons = (
      <IssueLink issue={issue} issueLinkState={issueLinkState} className="wu-btn wu-btn-dark">Open task</IssueLink>
    );
  }

  return (
    <article
      className={cn(
        "group relative flex flex-wrap items-center justify-between gap-4 rounded-xl px-[18px] py-4",
        failed ? "wu-card wu-card-failed" : "wu-card wu-card-needs",
      )}
    >
      <div className="flex min-w-0 flex-col gap-1.5" style={{ flex: "1 1 420px" }}>
        <div className="flex flex-wrap items-center gap-2">{chips}</div>
        <div className="text-[15px] font-semibold">{title}</div>
        <MetaLine parts={meta} />
      </div>
      <div className="flex flex-wrap gap-2">{buttons}</div>
      {dismiss ? <DismissButton onClick={dismiss} /> : null}
    </article>
  );
}

/** Root owner first, then each agent it handed off to (×n for repeats). */
function assigneeChain(
  workflow: WorkUpdateWorkflow,
  assigneeName: AssigneeName,
  assigneeKey: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null,
) {
  const chain: Array<{ name: string; key: string | null; count: number }> = [];
  const seen = new Map<string, { name: string; key: string | null; count: number }>();
  const add = (issue: Issue, countRun: boolean) => {
    const name = assigneeName(issue);
    if (!name) return;
    const existing = seen.get(name);
    if (existing) {
      if (countRun) existing.count += 1;
      return;
    }
    const entry = { name, key: assigneeKey(issue), count: countRun ? 1 : 0 };
    seen.set(name, entry);
    chain.push(entry);
  };
  if (workflow.root) add(workflow.root, false);
  for (const run of workflow.runs) add(run.issue, true);
  return chain;
}

function WorkflowCard({
  workflow,
  selected,
  onSelect,
  onOpenView,
  issueLinkState,
  assigneeName,
  assigneeKey,
  projectName,
}: {
  workflow: WorkUpdateWorkflow;
  selected: boolean;
  onSelect: () => void;
  onOpenView: (view: TaskView) => void;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  assigneeKey: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
  projectName: (projectId: string | null) => string | null;
}) {
  const [showEarlier, setShowEarlier] = useState(false);
  const chain = assigneeChain(workflow, assigneeName, assigneeKey);
  const earlierRuns = workflow.runs.filter((run) => isEarlierAttemptStatus(run.status));
  const collapseEarlier = earlierRuns.length > 0 && earlierRuns.length < workflow.runs.length && !showEarlier;
  const visibleRuns = collapseEarlier ? workflow.runs.filter((run) => !isEarlierAttemptStatus(run.status)) : workflow.runs;
  const root = workflow.root;
  const rootProject = projectName(root?.projectId ?? null);
  const runProject = projectName(workflow.runs[0]?.issue.projectId ?? null);
  const project = rootProject && runProject && rootProject !== runProject ? `${rootProject} → ${runProject}` : rootProject ?? runProject;

  return (
    <article
      onClick={onSelect}
      className={cn("wu-card flex cursor-pointer flex-col gap-3.5 p-[18px]", selected && "wu-card-selected")}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip status={workflow.status} dot />
            {workflow.counts.waiting > 0 && workflow.status !== "waiting" ? (
              <span className="wu-chip wu-chip-amber">{workflow.counts.waiting} waiting on you</span>
            ) : null}
            {root ? <IssueId issue={root} /> : null}
            {project ? <span className="text-[13px] wu-muted">{project}</span> : null}
          </div>
          {root ? (
            <IssueLink issue={root} issueLinkState={issueLinkState} className="text-base font-semibold hover:underline">
              {root.title}
            </IssueLink>
          ) : (
            <span className="text-base font-semibold wu-muted">Parent task</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[13px] wu-muted">
          {workflow.unreadCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--wu-link)" }}>
              <span className="wu-new" />
              {workflow.unreadCount} new
            </span>
          ) : null}
          <span>Updated {timeAgo(new Date(workflow.latestActivityAt))}</span>
          <TaskViewButtons compact onOpen={onOpenView} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[13px] wu-text-2">
        {chain.map((entry, index) => (
          <Fragment key={entry.name}>
            {index > 0 ? <ChainArrow /> : null}
            <span className="inline-flex items-center gap-1.5">
              <Avatar name={entry.name} colorKey={entry.key} you={entry.name === "You"} />
              {entry.count > 1 ? `${entry.name} ×${entry.count}` : entry.name}
            </span>
          </Fragment>
        ))}
        <span className="ml-auto wu-muted">{summarizeWorkflowRuns(workflow.counts, workflow.runs.length)}</span>
      </div>

      <div
        className="flex gap-1"
        role="img"
        aria-label={`Runs in order: ${workflow.runs.map((run) => STATUS_META[run.status].word).join(", ")}`}
      >
        {workflow.runs.map((run) => (
          <div key={run.issue.id} className="h-1.5 flex-1 rounded-[3px]" style={{ background: STATUS_META[run.status].bar }} />
        ))}
      </div>

      <div className="wu-rows flex flex-col" style={{ borderTop: "1px solid var(--wu-row-border)" }}>
        {visibleRuns.map((run) => (
          <RunRow
            key={run.issue.id}
            run={run}
            issueLinkState={issueLinkState}
            assigneeName={assigneeName}
            assigneeKey={assigneeKey}
          />
        ))}
        {collapseEarlier ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setShowEarlier(true);
            }}
            className="flex min-h-11 items-center gap-2 border-0 bg-transparent py-2.5 text-left text-[13px] wu-text-2"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="wu-muted">
              <path d="M9 6l6 6-6 6" />
            </svg>
            Show {earlierRuns.length} earlier failed {earlierRuns.length === 1 ? "attempt" : "attempts"}
            {earlierRuns.slice(0, 3).map((run) => <IssueId key={run.issue.id} issue={run.issue} />)}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function RunRow({
  run,
  issueLinkState,
  assigneeName,
  assigneeKey,
}: {
  run: WorkUpdateRun;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  assigneeKey: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
}) {
  const name = assigneeName(run.issue);
  return (
    <IssueLink
      issue={run.issue}
      issueLinkState={issueLinkState}
      className="wu-row-link flex flex-wrap items-center gap-3 py-2.5"
      style={run.depth > 0 ? { paddingLeft: 28 } : undefined}
    >
      {run.issue.isUnreadForMe ? <span className="wu-new" title="Unread" /> : <span style={{ width: 8, flex: "none" }} />}
      <StatusChip status={run.status} />
      <IssueId issue={run.issue} />
      {run.viaRoutine ? <span className="wu-chip wu-chip-gray" title="Created by a routine this workflow triggered">Routine</span> : null}
      <span className="min-w-0" style={{ flex: "1 1 240px" }}>{run.issue.title}</span>
      {name ? <Who name={name} colorKey={assigneeKey(run.issue)} you={name === "You"} /> : null}
      <span className="text-right text-[13px] wu-muted" style={{ width: 56 }}>
        {timeAgo(new Date(workUpdateActivityAt(run.issue)))}
      </span>
    </IssueLink>
  );
}

function HandoffPanel({
  workflow,
  issueLinkState,
  assigneeName,
  assigneeKey,
  projectName,
  onClose,
  onMarkRead,
  onOpenView,
}: {
  workflow: WorkUpdateWorkflow;
  issueLinkState: unknown;
  assigneeName: AssigneeName;
  assigneeKey: (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;
  projectName: (projectId: string | null) => string | null;
  onClose: () => void;
  onMarkRead: (issueIds: string[]) => void;
  onOpenView: (view: TaskView) => void;
}) {
  const [tab, setTab] = useState<"handoffs" | "outputs">("handoffs");
  const root = workflow.root;
  const owner = root ? assigneeName(root) : null;
  const project = projectName(root?.projectId ?? null);
  const runIssues = workflow.runs.map((run) => run.issue);
  const { byIssueId: outputsByIssue, loading: outputsLoading } = useRunOutputs(runIssues, true);
  const allOutputs = runIssues.flatMap((issue) => outputsByIssue.get(issue.id) ?? []);
  const unreadIds = [
    ...(workflow.rootInList && root?.isUnreadForMe ? [root.id] : []),
    ...workflow.runs.filter((run) => run.issue.isUnreadForMe).map((run) => run.issue.id),
  ];
  const open = workflow.status !== "done" && workflow.status !== "cancelled";

  const tabButton = (value: "handoffs" | "outputs", label: string) => (
    <button
      type="button"
      aria-pressed={tab === value}
      onClick={() => setTab(value)}
      className="min-h-8 rounded-lg px-3 text-[13px]"
      style={tab === value
        ? { fontWeight: 600, border: "1px solid var(--wu-border-strong)", background: "var(--wu-subtle)", color: "var(--wu-text)" }
        : { fontWeight: 500, border: "1px solid transparent", background: "transparent", color: "var(--wu-text-2)" }}
    >
      {label}
    </button>
  );

  return (
    <aside className="wu-card flex min-w-0 flex-col self-start xl:sticky xl:top-4" style={{ flex: "1 1 400px", maxWidth: 520 }} aria-labelledby="wu-detail">
      <div className="flex flex-col gap-2 px-5 pb-3.5 pt-[18px]" style={{ borderBottom: "1px solid var(--wu-border)" }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusChip status={workflow.status} dot />
            {root ? <IssueId issue={root} /> : null}
          </div>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border-0 bg-transparent wu-muted"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <h2 id="wu-detail" className="m-0 text-lg font-semibold">{root?.title ?? "Parent task"}</h2>
        <MetaLine parts={[owner ? `Owner: ${owner}` : null, project, `Updated ${timeAgo(new Date(workflow.latestActivityAt))}`]} />
        <div className="mt-1 flex gap-1" role="group" aria-label="Panel view">
          {tabButton("handoffs", "Handoffs")}
          {tabButton("outputs", `Outputs (${outputsLoading ? "…" : allOutputs.length})`)}
          {root ? (
            <IssueLink
              issue={root}
              issueLinkState={issueLinkState}
              className="inline-flex min-h-8 items-center rounded-lg px-3 text-[13px] font-medium wu-text-2"
            >
              Transcripts
            </IssueLink>
          ) : null}
        </div>
      </div>

      {tab === "handoffs" ? (
        <ol className="m-0 flex list-none flex-col px-5 pb-1.5 pt-[18px]">
          {owner && root ? (
            <HandoffStep name={owner} colorKey={assigneeKey(root)} connector>
              <div className="text-xs font-medium wu-muted">{owner} opened the parent task</div>
              <div className="font-medium">Framed the goal and handed it out</div>
            </HandoffStep>
          ) : null}
          {workflow.runs.map((run, index) => {
            const name = assigneeName(run.issue) ?? "Unassigned";
            const outputs = outputsByIssue.get(run.issue.id) ?? [];
            const previous = workflow.runs[index - 1];
            const retry = !!previous && isEarlierAttemptStatus(previous.status);
            return (
              <HandoffStep
                key={run.issue.id}
                name={name}
                colorKey={assigneeKey(run.issue)}
                connector={index < workflow.runs.length - 1 || open}
              >
                <div className="text-xs font-medium wu-muted">
                  {run.viaRoutine ? `Routine webhook → ${name}` : `${owner ?? "Lead"} → ${name}${retry ? " · retry" : ""}`}
                </div>
                <IssueLink issue={run.issue} issueLinkState={issueLinkState} className="font-medium hover:underline">
                  {run.issue.title}
                </IssueLink>
                <div className="flex items-center gap-2">
                  <StatusChip status={run.status} />
                  <IssueId issue={run.issue} />
                  <span className="text-xs wu-muted">{timeAgo(new Date(workUpdateActivityAt(run.issue)))}</span>
                </div>
                {outputs.slice(0, 2).map((output) => (
                  <OutputBox key={output.key} title={output.title} href={output.href} kind={output.kind} note={owner ? `passed to ${owner}` : null} />
                ))}
                {outputs.length > 2 ? <span className="text-xs wu-muted">+{outputs.length - 2} more outputs</span> : null}
              </HandoffStep>
            );
          })}
          {open && owner && root ? (
            <HandoffStep name={owner} colorKey={assigneeKey(root)} connector={false}>
              <div className="text-xs font-semibold" style={{ color: "var(--wu-violet-fg)" }}>
                Back with {owner} · {STATUS_META[workflow.status].word}
              </div>
              <div className="font-medium">
                {allOutputs.length} {allOutputs.length === 1 ? "output" : "outputs"} to combine before {issueIdText(root)} can close
              </div>
            </HandoffStep>
          ) : null}
        </ol>
      ) : (
        <div className="flex flex-col gap-2 px-5 py-[18px]">
          {outputsLoading ? <span className="wu-muted">Loading outputs…</span> : null}
          {!outputsLoading && allOutputs.length === 0 ? <span className="wu-muted">No outputs attached yet.</span> : null}
          {allOutputs.map((output) => {
            const from = runIssues.find((issue) => issue.id === output.issueId);
            return (
              <OutputBox
                key={output.key}
                title={output.title}
                href={output.href}
                kind={output.kind}
                note={from ? `from ${issueIdText(from)}` : null}
              />
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-2 px-5 pb-[18px] pt-3.5" style={{ borderTop: "1px solid var(--wu-border)" }}>
        <button type="button" className="wu-btn wu-btn-dark" onClick={() => onOpenView("map")}>Open agent map</button>
        <button type="button" className="wu-btn" onClick={() => onOpenView("timeline")}>Timeline</button>
        <button type="button" className="wu-btn" disabled={unreadIds.length === 0} onClick={() => onMarkRead(unreadIds)}>Mark read</button>
      </div>
    </aside>
  );
}

function OutputBox({ title, href, kind, note }: { title: string; href: string | null; kind: "document" | "link"; note: string | null }) {
  const body = (
    <>
      {kind === "link" ? <LinkIcon /> : <DocIcon />}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {note ? <span className="shrink-0 text-xs wu-muted">{note}</span> : null}
    </>
  );
  const className = "flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] wu-text-2";
  const style = { border: "1px dashed var(--wu-border-strong)" };
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={cn("wu-plain", className)} style={style}>{body}</a>
  ) : (
    <div className={className} style={style}>{body}</div>
  );
}

function HandoffStep({
  name,
  colorKey,
  connector,
  children,
}: {
  name: string;
  colorKey: string | null;
  connector: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <div className="flex flex-col items-center">
        <Avatar name={name} colorKey={colorKey} you={name === "You"} />
        {connector ? <div className="my-1 w-0.5 flex-1" style={{ background: "var(--wu-border)" }} /> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 pb-[18px]">{children}</div>
    </li>
  );
}
