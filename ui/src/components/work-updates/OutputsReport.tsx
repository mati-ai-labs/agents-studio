import type { ReactNode } from "react";
import type { WorkMapReport, WorkMapTone } from "@paperclipai/shared";
import { cn } from "../../lib/utils";
import "./work-updates.css";

/**
 * The issue Output tab's Report mode (design B2 · Synthesized report): a one-page brief
 * an agent wrote from every output of the work. Each line cites the files it came from;
 * a citation opens that file in the Files shelf.
 */

type Ref = NonNullable<WorkMapReport["summaryRefs"]>[number];
type Point = NonNullable<WorkMapReport["sections"][number]["points"]>[number];

export function OutputsReport({
  report,
  onOpenFile,
  onExport,
  onShare,
  onAsk,
  shared,
}: {
  report: WorkMapReport;
  onOpenFile: (fileId: string) => void;
  onExport: () => void;
  onShare: () => void;
  onAsk: () => void;
  shared: boolean;
}) {
  const refs = (list: Ref[] | undefined) =>
    list && list.length > 0 ? <> {list.map((ref, index) => <RefChip key={`${ref.label}-${index}`} item={ref} onOpenFile={onOpenFile} />)}</> : null;

  return (
    <div className="wu-report-body">
      <article className="wu-report-article">
        <div className="flex flex-col gap-1.5">
          {report.eyebrow ? <span className="wu-report-eyebrow">{report.eyebrow}</span> : null}
          <h2 className="m-0 text-[24px] font-bold leading-[30px]">
            {report.title}
            {report.code ? <span className="font-normal wu-muted"> {report.code}</span> : null}
          </h2>
          <p className="m-0 text-[14px] leading-[21px] wu-text-2">
            {report.summary}
            {refs(report.summaryRefs)}
          </p>
        </div>

        {report.verdicts && report.verdicts.length > 0 ? (
          <div className="wu-report-verdicts">
            {report.verdicts.map((verdict) => (
              <div key={verdict.label} className="wu-report-verdict" data-tone={verdict.pending ? undefined : verdict.tone ?? "gray"} data-pending={verdict.pending || undefined}>
                <span className="wu-report-verdict-label">{verdict.label}</span>
                <b className="wu-report-verdict-value">{verdict.value}</b>
                {verdict.note ? <span className="text-xs wu-text-2">{verdict.note}</span> : null}
              </div>
            ))}
          </div>
        ) : null}

        <div className="wu-report-sections">
          {report.sections.map((section, index) => (
            <section key={`${section.title}-${index}`} className={cn("flex flex-col gap-2", section.width === "full" && "wu-report-full")}>
              <h3 className="m-0 text-[15px] font-semibold">{section.title}</h3>
              {section.points && section.points.length > 0 ? (
                <ul className="m-0 list-disc pl-[18px] text-[14px]">
                  {section.points.map((point, pointIndex) => (
                    <li key={pointIndex} className="py-1.5 leading-5">
                      {point.text}
                      {refs(point.refs)}
                    </li>
                  ))}
                </ul>
              ) : null}
              {section.stats && section.stats.length > 0 ? (
                <div className="wu-report-stats">
                  {section.stats.map((stat) => (
                    <div key={`${stat.value}-${stat.label}`} className="wu-report-stat">
                      <b className="text-[24px] font-bold leading-[30px]">{stat.value}</b>
                      <span className="text-[13px] wu-text-2">{stat.label}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {section.note ? <NoteLine point={section.note} refs={refs} /> : null}
            </section>
          ))}
        </div>
      </article>

      <aside className="wu-report-aside">
        {report.builtFrom && report.builtFrom.length > 0 ? (
          <section className="wu-report-card" aria-label="Built from">
            <b className="text-[15px] font-semibold">
              Built from {report.builtFrom.length} output{report.builtFrom.length === 1 ? "" : "s"}
            </b>
            <p className="mb-2 mt-1 text-xs wu-muted">Every line in the brief links to the output it came from.</p>
            {report.builtFrom.map((item, index) => {
              const body = (
                <>
                  <span className={cn("wu-av", item.tone ? `wu-chip-${item.tone}` : "wu-chip-gray")}>
                    {(item.short ?? item.label.slice(0, 2)).toUpperCase()}
                  </span>
                  <span className="flex min-w-0 flex-col" style={{ lineHeight: "normal" }}>
                    <span className="truncate text-[13px] font-medium">{item.label}</span>
                    {item.meta ? <span className="truncate text-xs wu-muted">{item.meta}</span> : null}
                  </span>
                </>
              );
              return item.fileId ? (
                <button key={`${item.label}-${index}`} type="button" className="wu-report-source" onClick={() => onOpenFile(item.fileId!)}>
                  {body}
                </button>
              ) : (
                <div key={`${item.label}-${index}`} className="wu-report-source">{body}</div>
              );
            })}
          </section>
        ) : null}
        <section className="wu-report-card flex flex-col gap-2.5" aria-label="Actions">
          <b className="text-[15px] font-semibold">Take it further</b>
          <button type="button" className="wu-btn wu-btn-dark justify-center" onClick={onExport}>Export brief</button>
          <button type="button" className="wu-btn justify-center" onClick={onShare}>{shared ? "Link copied" : "Share brief"}</button>
          <button type="button" className="wu-btn justify-center" onClick={onAsk}>Ask the agent about this brief</button>
        </section>
      </aside>
    </div>
  );
}

function NoteLine({ point, refs }: { point: Point; refs: (list: Ref[] | undefined) => ReactNode }) {
  return (
    <span className="text-xs wu-muted">
      {point.text}
      {refs(point.refs)}
    </span>
  );
}

function RefChip({ item, onOpenFile }: { item: Ref; onOpenFile: (fileId: string) => void }) {
  const tone: WorkMapTone = item.tone ?? "gray";
  if (!item.fileId) return <span className="wu-report-ref" data-tone={tone}>{item.label}</span>;
  return (
    <button type="button" className="wu-report-ref" data-tone={tone} onClick={() => onOpenFile(item.fileId!)} title="Open in Files">
      {item.label}
    </button>
  );
}

/** The brief as Markdown, for "Export brief". */
export function reportToMarkdown(report: WorkMapReport): string {
  const cite = (refs: Ref[] | undefined) => (refs && refs.length > 0 ? ` _(${refs.map((ref) => ref.label).join("; ")})_` : "");
  const lines: string[] = [];
  if (report.eyebrow) lines.push(`_${report.eyebrow}_`, "");
  lines.push(`# ${report.title}${report.code ? ` (${report.code})` : ""}`, "", `${report.summary}${cite(report.summaryRefs)}`, "");
  if (report.verdicts?.length) {
    lines.push("| Verdict | Result | Note |", "| --- | --- | --- |");
    for (const verdict of report.verdicts) lines.push(`| ${verdict.label} | ${verdict.value} | ${verdict.note ?? ""} |`);
    lines.push("");
  }
  for (const section of report.sections) {
    lines.push(`## ${section.title}`, "");
    for (const point of section.points ?? []) lines.push(`- ${point.text}${cite(point.refs)}`);
    for (const stat of section.stats ?? []) lines.push(`- **${stat.value}** ${stat.label}`);
    if (section.note) lines.push("", `${section.note.text}${cite(section.note.refs)}`);
    lines.push("");
  }
  if (report.builtFrom?.length) {
    lines.push("## Built from", "");
    for (const item of report.builtFrom) lines.push(`- ${item.label}${item.meta ? ` (${item.meta})` : ""}`);
    lines.push("");
  }
  if (report.byline) lines.push(`_${report.byline}_`);
  return lines.join("\n");
}
