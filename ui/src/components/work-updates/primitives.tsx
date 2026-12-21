import type { CSSProperties, ReactNode } from "react";
import type { AgentRole, Issue } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import {
  createIssueDetailPath,
  rememberIssueDetailLocationState,
  withIssueDetailHeaderSeed,
} from "../../lib/issueDetailBreadcrumb";
import { cn } from "../../lib/utils";
import type { WorkUpdateStatus } from "../../lib/work-updates";
import { deriveInitials } from "../Identity";
import "./work-updates.css";

export const STATUS_META: Record<WorkUpdateStatus, { label: string; chip: string; bar: string; word: string }> = {
  waiting: { label: "Waiting on you", chip: "wu-chip-amber", bar: "var(--wu-bar-amber)", word: "waiting on you" },
  running: { label: "Running", chip: "wu-chip-violet", bar: "var(--wu-bar-violet)", word: "running" },
  failed: { label: "Failed", chip: "wu-chip-red", bar: "var(--wu-bar-red)", word: "failed" },
  review: { label: "In review", chip: "wu-chip-sky", bar: "var(--wu-bar-sky)", word: "in review" },
  todo: { label: "To do", chip: "wu-chip-gray", bar: "var(--wu-bar-gray)", word: "to do" },
  done: { label: "Done", chip: "wu-chip-green", bar: "var(--wu-bar-green)", word: "done" },
  cancelled: { label: "Cancelled", chip: "wu-chip-gray", bar: "var(--wu-bar-gray)", word: "cancelled" },
};

export function StatusChip({ status, label, dot = false }: { status: WorkUpdateStatus; label?: string; dot?: boolean }) {
  return (
    <span className={cn("wu-chip", STATUS_META[status].chip)}>
      {dot ? <span className="wu-dot" /> : null}
      {label ?? STATUS_META[status].label}
    </span>
  );
}

/** Avatar colours from the design (CTO slate, engineers blue, builders pink, …), picked per agent. */
const AVATAR_PALETTE: Array<[string, string]> = [
  ["#E2E8F0", "#334155"],
  ["#DBEAFE", "#1E40AF"],
  ["#FCE7F3", "#9D174D"],
  ["#CCFBF1", "#115E59"],
  ["#ECFCCB", "#3F6212"],
  ["#EDE9FE", "#5B21B6"],
  ["#FFEDD5", "#9A3412"],
];

function hashKey(key: string): number {
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) | 0;
  return Math.abs(hash);
}

export function Avatar({ name, colorKey, you = false }: { name: string; colorKey?: string | null; you?: boolean }) {
  const [background, color] = you
    ? ["var(--wu-dark-btn-bg)", "var(--wu-dark-btn-fg)"]
    : AVATAR_PALETTE[hashKey(colorKey ?? name) % AVATAR_PALETTE.length]!;
  return (
    <span className="wu-av" style={{ background, color }} aria-hidden="true">
      {deriveInitials(name)}
    </span>
  );
}

export function Who({ name, colorKey, you = false, className }: {
  name: string;
  colorKey?: string | null;
  you?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-[13px] wu-text-2", className)}>
      <Avatar name={name} colorKey={colorKey} you={you} />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function IssueId({ issue }: { issue: Pick<Issue, "id" | "identifier"> }) {
  return <span className="wu-id">{issue.identifier ?? issue.id.slice(0, 8)}</span>;
}

export function issueIdText(issue: Pick<Issue, "id" | "identifier">) {
  return issue.identifier ?? issue.id.slice(0, 8);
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
      className={cn("wu-plain", className)}
      style={style}
    >
      {children}
    </Link>
  );
}

/** Lane subtitle from the design ("Leadership", "Engineering"). */
export function agentRoleGroup(role: AgentRole | string | null | undefined): string | null {
  switch (role) {
    case "ceo":
    case "cto":
    case "cmo":
    case "cfo":
      return "Leadership";
    case "engineer":
    case "devops":
    case "qa":
    case "security":
      return "Engineering";
    case "designer":
      return "Design";
    case "pm":
      return "Product";
    case "researcher":
      return "Research";
    case "general":
      return "Agent";
    default:
      return null;
  }
}

export interface AgentLookup {
  name: (agentId: string | null) => string | null;
  role: (agentId: string | null) => string | null;
}

export type AssigneeName = (issue: Pick<Issue, "assigneeAgentId" | "assigneeUserId">) => string | null;

/** Small inline SVG arrow used between map lanes. */
export function ArrowLine({
  direction,
  length,
  dashed = false,
  head = true,
  className,
  style,
}: {
  direction: "right" | "down" | "up";
  length: number | string;
  dashed?: boolean;
  head?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const horizontal = direction === "right";
  const lineClass = dashed ? "wu-retry" : "wu-arrow";
  const fillClass = dashed ? "wu-retry-fill" : "wu-arrow-fill";
  return (
    <svg
      aria-hidden="true"
      className={className}
      style={{
        overflow: "visible",
        width: horizontal ? length : 8,
        height: horizontal ? 8 : length,
        flex: "none",
        ...style,
      }}
      preserveAspectRatio="none"
      viewBox={horizontal ? "0 0 100 8" : "0 0 8 100"}
    >
      {horizontal ? (
        <line x1="0" y1="4" x2={head ? 96 : 100} y2="4" className={lineClass} strokeWidth="2" strokeDasharray={dashed ? "6 6" : undefined} vectorEffect="non-scaling-stroke" />
      ) : direction === "down" ? (
        <line x1="4" y1="0" x2="4" y2={head ? 96 : 100} className={lineClass} strokeWidth="2" strokeDasharray={dashed ? "6 6" : undefined} vectorEffect="non-scaling-stroke" />
      ) : (
        <line x1="4" y1="100" x2="4" y2={head ? 4 : 0} className={lineClass} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      )}
      {head ? (
        horizontal ? (
          <path d="M92 0 L100 4 L92 8 Z" className={fillClass} />
        ) : direction === "down" ? (
          <path d="M0 92 L4 100 L8 92 Z" className={fillClass} />
        ) : (
          <path d="M0 8 L4 0 L8 8 Z" className={fillClass} />
        )
      ) : null}
    </svg>
  );
}

export function DocIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ flex: "none" }} className="wu-text-2">
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <path d="M14 3v6h6" />
    </svg>
  );
}

export function LinkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ flex: "none" }} className="wu-text-2">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}
