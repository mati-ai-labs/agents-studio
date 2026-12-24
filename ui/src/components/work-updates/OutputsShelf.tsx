import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Issue, IssueWorkMapRecord, WorkMapOutputFile, WorkMapOutputs, WorkMapTone } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { issuesApi } from "../../api/issues";
import { workMapsApi } from "../../api/workMaps";
import { queryKeys } from "../../lib/queryKeys";
import { cn } from "../../lib/utils";
import {
  OUTPUT_FILTER_LABELS,
  buildFallbackOutputs,
  countShelf,
  outputFilterGroup,
  outputHref,
  withTaskDocuments,
  type OutputFilterGroup,
  type ShelfSourceData,
} from "../../lib/outputs-shelf";
import { OutputsReport, reportToMarkdown } from "./OutputsReport";
import "./work-updates.css";

/**
 * The issue Output tab (design B1 · Files shelf): what the work produced, grouped and
 * explained, with a preview of the selected file. Agent-built when the work map has
 * `outputs`; otherwise grouped from the raw files of the issue and its sub-tasks.
 * The task's own documents open here in full (read, edit, revisions), in place of the
 * issue page's old Documents section.
 */

/** What the document view shows: one of the task's documents, or the new-document form. */
export type OutputDocumentView = { kind: "document"; key: string } | { kind: "new" };

const KIND_BADGE: Record<WorkMapOutputFile["kind"], { label: string; bg: string; fg: string }> = {
  json: { label: "JSON", bg: "#EEF2FF", fg: "#3730A3" },
  csv: { label: "CSV", bg: "#ECFEFF", fg: "#155E75" },
  md: { label: "MD", bg: "#F0FDF4", fg: "#166534" },
  doc: { label: "DOC", bg: "#FFF7ED", fg: "#9A3412" },
  pdf: { label: "PDF", bg: "#FEF2F2", fg: "#991B1B" },
  html: { label: "HTML", bg: "#FDF4FF", fg: "#86198F" },
  image: { label: "IMG", bg: "#F5F3FF", fg: "#5B21B6" },
  text: { label: "TXT", bg: "#F5F5F4", fg: "#44403C" },
  link: { label: "LINK", bg: "#EFF6FF", fg: "#1E40AF" },
  other: { label: "FILE", bg: "#F5F5F4", fg: "#44403C" },
};

const TONE_CHIP: Record<WorkMapTone, string> = {
  green: "wu-chip-green",
  amber: "wu-chip-amber",
  red: "wu-chip-red",
  violet: "wu-chip-violet",
  sky: "wu-chip-sky",
  gray: "wu-chip-gray",
};

type Filter = "all" | OutputFilterGroup | "sources";
type GroupBy = "stage" | "type";

function KindTile({ kind, size = 40 }: { kind: WorkMapOutputFile["kind"]; size?: number }) {
  const badge = KIND_BADGE[kind];
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center font-mono text-[11px] font-bold"
      style={{ width: size, height: size, borderRadius: 10, background: badge.bg, color: badge.fg }}
      aria-hidden="true"
    >
      {badge.label}
    </span>
  );
}

function LinkGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="shrink-0 wu-text-2">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

/** Raw outputs of the issue and its sub-tasks, for the auto-grouped shelf. */
function useShelfSources(issueIds: string[], enabled: boolean) {
  const attachments = useQueries({
    queries: issueIds.map((id) => ({
      queryKey: queryKeys.issues.attachments(id),
      queryFn: () => issuesApi.listAttachments(id),
      enabled,
      staleTime: 30_000,
    })),
  });
  const documents = useQueries({
    queries: issueIds.map((id) => ({
      queryKey: queryKeys.issues.documents(id),
      queryFn: () => issuesApi.listDocuments(id),
      enabled,
      staleTime: 30_000,
    })),
  });
  const workProducts = useQueries({
    queries: issueIds.map((id) => ({
      queryKey: queryKeys.issues.workProducts(id),
      queryFn: () => issuesApi.listWorkProducts(id),
      enabled,
      staleTime: 30_000,
    })),
  });
  const byIssueId = new Map<string, ShelfSourceData>();
  issueIds.forEach((id, index) => {
    byIssueId.set(id, {
      attachments: attachments[index]?.data ?? [],
      documents: documents[index]?.data ?? [],
      workProducts: workProducts[index]?.data ?? [],
    });
  });
  const loading = enabled && [...attachments, ...documents, ...workProducts].some((query) => query.isLoading);
  return { byIssueId, loading };
}

export function OutputsShelf({
  issue,
  childIssues,
  onAsk,
  renderDocument,
  toolbarActions,
  openDocumentRequest = null,
}: {
  issue: Pick<Issue, "id" | "identifier" | "title"> & Partial<Pick<Issue, "legacyPlanDocument">>;
  childIssues: Array<Pick<Issue, "id" | "identifier" | "title">>;
  /** "Ask the agent about this brief": e.g. switch to the issue's chat. */
  onAsk?: () => void;
  /**
   * Draws one of the task's documents in full, or the new-document form. Without it,
   * documents open by link and there is no "New document".
   */
  renderDocument?: (view: OutputDocumentView, actions: { open: (key: string) => void; close: () => void }) => ReactNode;
  /** More buttons for the Files toolbar (e.g. upload). */
  toolbarActions?: ReactNode;
  /** Open this document (a #document-<key> link); the nonce reopens the same key. */
  openDocumentRequest?: { key: string; nonce: number } | null;
}) {
  const queryClient = useQueryClient();
  const { data: record } = useQuery({
    queryKey: queryKeys.issues.workMap(issue.id),
    queryFn: () => workMapsApi.get(issue.id),
    refetchInterval: (query) => ((query.state.data as IssueWorkMapRecord | null | undefined)?.status === "building" ? 5000 : false),
  });
  const build = useMutation({
    mutationFn: () => workMapsApi.build(issue.id),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.issues.workMap(issue.id), next),
  });

  const agentOutputs = record?.map?.outputs ?? null;
  const issueIds = useMemo(() => [issue.id, ...childIssues.map((child) => child.id)], [childIssues, issue.id]);
  const { byIssueId, loading } = useShelfSources(issueIds, !agentOutputs);
  // The task's own documents, always live: an agent-built shelf is a snapshot.
  const { data: taskDocuments } = useQuery({
    queryKey: queryKeys.issues.documents(issue.id),
    queryFn: () => issuesApi.listDocuments(issue.id),
    staleTime: 30_000,
  });
  const outputs: WorkMapOutputs = useMemo(
    () => withTaskDocuments(
      agentOutputs ?? buildFallbackOutputs(issue, childIssues, byIssueId),
      issue,
      taskDocuments ?? [],
      { legacyPlan: issue.legacyPlanDocument ?? null, agentBuilt: !!agentOutputs },
    ),
    [agentOutputs, byIssueId, childIssues, issue, taskDocuments],
  );
  const issueIdentifierById = useMemo(() => {
    const map = new Map<string, string>();
    for (const target of [issue, ...childIssues]) if (target.identifier) map.set(target.id, target.identifier);
    return map;
  }, [childIssues, issue]);

  const counts = useMemo(() => countShelf(outputs), [outputs]);
  const [filter, setFilter] = useState<Filter>("all");
  const [groupBy, setGroupBy] = useState<GroupBy>("stage");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"files" | "report">(() =>
    typeof window !== "undefined" && window.location.hash === "#output-report" ? "report" : "files",
  );
  const [shared, setShared] = useState(false);
  const report = agentOutputs?.report ?? null;
  const [openDocument, setOpenDocument] = useState<OutputDocumentView | null>(() =>
    renderDocument && openDocumentRequest ? { kind: "document", key: openDocumentRequest.key } : null,
  );
  useEffect(() => {
    if (!renderDocument || !openDocumentRequest) return;
    setOpenDocument({ kind: "document", key: openDocumentRequest.key });
    setMode("files");
    // Only a new request reopens; renderDocument changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDocumentRequest?.key, openDocumentRequest?.nonce]);
  const documentActions = useMemo(() => ({
    open: (key: string) => setOpenDocument({ kind: "document", key }),
    close: () => setOpenDocument(null),
  }), []);
  /** The task's own documents open in the document view; others open on their task's page. */
  const opensHere = (file: WorkMapOutputFile) =>
    renderDocument && file.source?.type === "document" && file.source.issueId === issue.id ? file.source.key : null;

  const sections = useMemo(() => {
    const visible = (file: WorkMapOutputFile) => filter === "all" || (filter !== "sources" && outputFilterGroup(file.kind) === filter);
    if (filter === "sources") return [];
    if (groupBy === "type") {
      const groups = new Map<OutputFilterGroup, WorkMapOutputFile[]>();
      for (const section of outputs.sections) {
        for (const file of section.files) {
          if (!visible(file)) continue;
          const group = outputFilterGroup(file.kind);
          groups.set(group, [...(groups.get(group) ?? []), file]);
        }
      }
      return [...groups.entries()].map(([group, files]) => ({ id: group, title: OUTPUT_FILTER_LABELS[group], hint: `${files.length}`, files }));
    }
    return outputs.sections
      .map((section) => ({ ...section, files: section.files.filter(visible) }))
      .filter((section) => section.files.length > 0);
  }, [filter, groupBy, outputs.sections]);

  const allFiles = useMemo(() => outputs.sections.flatMap((section) => section.files), [outputs.sections]);
  const selected = allFiles.find((file) => file.id === selectedId)
    ?? sections[0]?.files.find((file) => (file.stats?.length ?? 0) > 0)
    ?? sections[0]?.files[0]
    ?? null;
  useEffect(() => {
    if (selectedId && !allFiles.some((file) => file.id === selectedId)) setSelectedId(null);
  }, [allFiles, selectedId]);

  const downloadable = allFiles.filter((file) => file.source?.type === "attachment");
  const downloadAll = () => {
    for (const file of downloadable) {
      const target = outputHref(file);
      if (!target) continue;
      const anchor = document.createElement("a");
      anchor.href = target.href;
      anchor.download = file.name;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }
  };

  const filterButton = (value: Filter, label: string, count?: number) => {
    const active = filter === value;
    return (
      <button
        key={value}
        type="button"
        aria-pressed={active}
        onClick={() => setFilter(value)}
        className="min-h-8 rounded-full px-3 text-xs font-medium"
        style={active
          ? { border: "1px solid var(--wu-dark-btn-bg)", background: "var(--wu-dark-btn-bg)", color: "var(--wu-dark-btn-fg)" }
          : { border: "1px solid var(--wu-border-strong)", background: "var(--wu-surface)", color: "var(--wu-text-2)" }}
      >
        {label}{count !== undefined ? ` ${count}` : ""}
      </button>
    );
  };

  const building = record?.status === "building";

  // A citation or "Built from" row opens that file in the Files shelf.
  const openFile = (fileId: string) => {
    setFilter("all");
    setSelectedId(fileId);
    setMode("files");
  };
  const exportReport = () => {
    if (!report) return;
    const blob = new Blob([reportToMarkdown(report)], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${issue.identifier ?? "report"} brief.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };
  const shareReport = () => {
    const url = `${window.location.origin}${window.location.pathname}#output-report`;
    void navigator.clipboard?.writeText(url).then(() => {
      setShared(true);
      window.setTimeout(() => setShared(false), 2000);
    });
  };
  const isEmpty = counts.total === 0 && counts.sources === 0;

  return (
    <div className="wu wu-shelf flex flex-col gap-5" style={{ background: "transparent" }}>
      {/* One row, as in the design: output mode · type filters · actions (Report: mode · byline). */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Output mode" className="wu-segment">
          <button type="button" aria-current={mode === "files" ? "page" : undefined} onClick={() => setMode("files")}>Files</button>
          <button type="button" aria-current={mode === "report" ? "page" : undefined} onClick={() => setMode("report")}>Report</button>
        </nav>
        {mode === "report" ? (
          report?.byline ? <span className="text-[13px] wu-muted">{report.byline}</span> : null
        ) : openDocument && renderDocument ? (
          <button type="button" className="wu-btn mr-auto" onClick={documentActions.close}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6" /></svg>
            All files
          </button>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter outputs">
              {filterButton("all", "All")}
              {(Object.keys(OUTPUT_FILTER_LABELS) as OutputFilterGroup[])
                .filter((group) => counts.byGroup[group] > 0)
                .map((group) => filterButton(group, OUTPUT_FILTER_LABELS[group], counts.byGroup[group]))}
              {counts.sources > 0 ? filterButton("sources", "Sources cited", counts.sources) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <ExplainButton
                agentBuilt={!!agentOutputs}
                building={building}
                requesting={build.isPending}
                onBuild={() => build.mutate()}
              />
              <button type="button" className="wu-btn" onClick={() => setGroupBy((current) => (current === "stage" ? "type" : "stage"))}>
                Group by: {groupBy === "stage" ? "Stage" : "Type"}
              </button>
              <button type="button" className="wu-btn" onClick={downloadAll} disabled={downloadable.length === 0} title={downloadable.length === 0 ? "No downloadable files" : `Download ${downloadable.length} files`}>
                Download all
              </button>
              {toolbarActions}
              {renderDocument ? (
                <button type="button" className="wu-btn" onClick={() => setOpenDocument({ kind: "new" })}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                  New document
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>
      <ShelfStatus building={building} record={record ?? null} error={build.error instanceof Error ? build.error.message : null} />

      {mode === "report" ? (
        report ? (
          <OutputsReport
            report={report}
            onOpenFile={openFile}
            onExport={exportReport}
            onShare={shareReport}
            onAsk={() => onAsk?.()}
            shared={shared}
          />
        ) : (
          <ReportEmpty building={building} requesting={build.isPending} onBuild={() => build.mutate()} />
        )
      ) : openDocument && renderDocument ? (
        <div className="wu-document-view">{renderDocument(openDocument, documentActions)}</div>
      ) : isEmpty ? (
        <div className="wu-card px-6 py-12 text-center wu-muted">
          {loading ? "Loading outputs…" : "No files, documents or links have been produced for this task yet."}
        </div>
      ) : (
        <div className="wu-shelf-body">
          <div className="wu-shelf-main flex w-full min-w-0 flex-1 flex-col gap-5">
            {sections.map((section) => (
              <section key={section.id} className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 className="m-0 text-sm font-semibold">{section.title}</h2>
                  {section.hint ? <span className="text-xs wu-muted">{section.hint}</span> : null}
                </div>
                <div className={cn("grid gap-3", section.files.length >= 4 ? "wu-shelf-grid-4" : "wu-shelf-grid-3")}>
                  {section.files.map((file) => (
                    <FileCard key={file.id} file={file} selected={selected?.id === file.id} onSelect={() => setSelectedId(file.id)} />
                  ))}
                </div>
              </section>
            ))}
            {(filter === "all" || filter === "sources") && outputs.sources && outputs.sources.length > 0 ? (
              <section className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 className="m-0 text-sm font-semibold">Sources cited</h2>
                  <span className="text-xs wu-muted">primary evidence the work relied on</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {outputs.sources.map((source) => {
                    const chip = (
                      <>
                        <LinkGlyph />
                        {source.label}
                      </>
                    );
                    const className = "inline-flex min-h-8 items-center gap-1.5 rounded-[8px] px-2.5 text-xs wu-plain";
                    const style = { border: "1px solid var(--wu-border)", background: "var(--wu-surface)", color: "var(--wu-text)" };
                    return source.url ? (
                      <a key={source.label} href={source.url} target="_blank" rel="noreferrer" className={className} style={style}>{chip}</a>
                    ) : (
                      <span key={source.label} className={className} style={style}>{chip}</span>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </div>
          {selected ? (
            <FilePreview
              file={selected}
              issueIdentifierById={issueIdentifierById}
              onOpenHere={opensHere(selected) ? () => documentActions.open(opensHere(selected)!) : undefined}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Report mode before an agent has written the brief. */
function ReportEmpty({ building, requesting, onBuild }: { building: boolean; requesting: boolean; onBuild: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[14px] px-6 py-14 text-center" style={{ background: "var(--wu-surface)", border: "1px solid var(--wu-border)" }}>
      <b className="text-[15px] font-semibold">{building ? "An agent is writing the report" : "No report yet"}</b>
      <p className="m-0 max-w-[520px] text-[13px] leading-5 wu-muted">
        {building
          ? "It's reading every output of this work. The brief appears here when it's done."
          : "An agent can read every output of this work and write a one-page brief: the verdicts, why it's interesting, watch-outs, key numbers, gaps and next steps, with each line linked to the file it came from."}
      </p>
      {building ? null : (
        <button type="button" className="wu-btn wu-btn-dark" onClick={onBuild} disabled={requesting}>
          {requesting ? "Starting…" : "Write the report with an agent"}
        </button>
      )}
    </div>
  );
}

/** Asks an agent to sort and explain the outputs (same run as the work map). */
function ExplainButton({ agentBuilt, building, requesting, onBuild }: {
  agentBuilt: boolean;
  building: boolean;
  requesting: boolean;
  onBuild: () => void;
}) {
  if (agentBuilt && !building) return null;
  return (
    <button
      type="button"
      className="wu-btn"
      onClick={onBuild}
      disabled={building || requesting}
      title="Have an agent sort these into stages and explain what each file holds and why it matters"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      </svg>
      {building ? "Explaining…" : requesting ? "Starting…" : "Explain with agent"}
    </button>
  );
}

function ShelfStatus({ building, record, error }: { building: boolean; record: IssueWorkMapRecord | null; error: string | null }) {
  const message = error
    ?? (building
      ? `An agent is going through this work's files${record?.buildIssueIdentifier ? ` (${record.buildIssueIdentifier})` : ""}; this updates when it's done.`
      : record?.status === "failed" ? record.error ?? "The last explanation didn't finish." : null);
  if (!message) return null;
  return <p className="-mt-3 m-0 text-xs wu-muted" role="status">{message}</p>;
}

function FileCard({ file, selected, onSelect }: { file: WorkMapOutputFile; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className="flex min-w-0 flex-col gap-2.5 rounded-[12px] p-3.5 text-left"
      style={{
        background: "var(--wu-surface)",
        border: selected ? "1.5px solid var(--wu-focus)" : "1px solid var(--wu-border)",
        boxShadow: selected ? "0 0 0 3px var(--wu-focus-ring)" : undefined,
        color: "var(--wu-text)",
      }}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <KindTile kind={file.kind} />
        <span className="flex min-w-0 flex-col">
          <b className="text-[13px] font-semibold [overflow-wrap:anywhere]">{file.name}</b>
          {file.meta ? <span className="text-xs wu-muted [overflow-wrap:anywhere]">{file.meta}</span> : null}
        </span>
      </span>
      <span className="text-xs leading-[17px] wu-text-2">{file.description}</span>
      {file.badge ? (
        <span><span className={cn("wu-chip", TONE_CHIP[file.badge.tone])}>{file.badge.label}</span></span>
      ) : null}
    </button>
  );
}

function StatTiles({ stats }: { stats: Array<{ value: string; label: string }> }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {stats.map((stat) => (
        <div key={`${stat.label}-${stat.value}`} className="flex min-w-0 flex-col rounded-[10px] px-3 py-2.5" style={{ background: "var(--wu-subtle)", lineHeight: "normal" }}>
          <b className="truncate text-[18px] font-bold" style={{ lineHeight: "normal" }} title={stat.value}>{stat.value}</b>
          <span className="text-xs wu-text-2" style={{ lineHeight: "normal" }}>{stat.label}</span>
        </div>
      ))}
    </div>
  );
}

function FilePreview({ file, issueIdentifierById, onOpenHere }: {
  file: WorkMapOutputFile;
  issueIdentifierById: ReadonlyMap<string, string>;
  /** Open the document in this tab instead of following its link. */
  onOpenHere?: () => void;
}) {
  const target = outputHref(file, issueIdentifierById);
  const [copied, setCopied] = useState(false);
  const absolute = target ? (target.href.startsWith("http") ? target.href : `${window.location.origin}${target.href}`) : null;
  const openButton: ReactNode = onOpenHere
    ? <button type="button" className="wu-btn wu-btn-dark" onClick={onOpenHere}>Open</button>
    : target
    ? target.internal
      ? <Link to={target.href} className="wu-btn wu-btn-dark wu-plain">Open</Link>
      : <a href={target.href} target="_blank" rel="noreferrer" className="wu-btn wu-btn-dark wu-plain">Open</a>
    : null;
  return (
    <aside
      className="wu-shelf-preview flex shrink-0 flex-col gap-4 rounded-[14px] p-5"
      style={{ background: "var(--wu-surface)", border: "1px solid var(--wu-border)" }}
      aria-label="Preview"
    >
      <div className="flex items-center gap-3">
        <KindTile kind={file.kind} />
        <div className="flex min-w-0 flex-col" style={{ lineHeight: "normal" }}>
          <b className="text-base font-semibold [overflow-wrap:anywhere]">{file.name}</b>
          {file.meta ? <span className="text-xs wu-muted">{file.meta}</span> : null}
        </div>
      </div>
      {/* As in the design: the verdict chip with a one-line note beside it. */}
      <div className="flex flex-wrap items-center gap-2">
        {file.badge ? <span className={cn("wu-chip", TONE_CHIP[file.badge.tone])}>{file.badge.label}</span> : null}
        <span className="text-xs wu-text-2">{file.note ?? file.description}</span>
      </div>
      {file.stats && file.stats.length > 0 ? <StatTiles stats={file.stats} /> : null}
      {file.highlights?.map((highlight) => (
        <div key={highlight.title} className="flex flex-col gap-1.5">
          <b className="text-[13px] font-semibold">{highlight.title}</b>
          {highlight.stats && highlight.stats.length > 0 ? <StatTiles stats={highlight.stats} /> : null}
          {highlight.bullets && highlight.bullets.length > 0 ? (
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-[18px] text-[13px] wu-text-2" style={{ lineHeight: "normal" }}>
              {highlight.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}
            </ul>
          ) : null}
        </div>
      ))}
      {file.usedBy && file.usedBy.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <b className="text-[13px] font-semibold">Used by</b>
          <div className="flex flex-wrap gap-2">
            {file.usedBy.map((use) => (
              <span key={`${use.label}-${use.issueIdentifier ?? ""}`} className={cn("wu-chip", TONE_CHIP[use.tone ?? "gray"])}>
                {use.label}{use.issueIdentifier ? ` · ${use.issueIdentifier}` : ""}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-3.5" style={{ borderTop: "1px solid var(--wu-row-border)" }}>
        {openButton}
        {target?.download ? <a href={target.href} download={file.name} className="wu-btn wu-plain">Download</a> : null}
        {absolute ? (
          <button
            type="button"
            className="wu-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(absolute).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
