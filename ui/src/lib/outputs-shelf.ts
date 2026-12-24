import type {
  Issue,
  IssueAttachment,
  IssueDocument,
  IssueWorkProduct,
  WorkMapOutputFile,
  WorkMapOutputKind,
  WorkMapOutputs,
} from "@paperclipai/shared";

/**
 * The issue Output tab's "Files shelf": every file, document and link the work produced.
 * An agent writes the curated version (sections, plain descriptions, key numbers) as part
 * of the work map; until then this builds a shelf from the raw attachments, documents and
 * work products of the issue and its sub-tasks.
 */

export type OutputFilterGroup = "data" | "documents" | "text" | "images" | "links";

export const OUTPUT_FILTER_LABELS: Record<OutputFilterGroup, string> = {
  data: "Data files",
  documents: "Documents",
  text: "Text summaries",
  images: "Images",
  links: "Links",
};

export function outputFilterGroup(kind: WorkMapOutputKind): OutputFilterGroup {
  switch (kind) {
    case "json":
    case "csv":
      return "data";
    case "doc":
    case "pdf":
    case "html":
      return "documents";
    case "md":
    case "text":
      return "text";
    case "image":
      return "images";
    default:
      return "links";
  }
}

export function outputKindFromName(name: string, contentType?: string | null): WorkMapOutputKind {
  const lower = name.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  if (ext === "json" || contentType === "application/json") return "json";
  if (ext === "csv" || ext === "tsv" || ext === "xlsx" || contentType === "text/csv") return "csv";
  if (ext === "md" || ext === "markdown" || contentType === "text/markdown") return "md";
  if (ext === "pdf" || contentType === "application/pdf") return "pdf";
  if (ext === "html" || ext === "htm" || contentType === "text/html") return "html";
  if (ext === "doc" || ext === "docx" || ext === "pptx" || ext === "odt") return "doc";
  if (ext === "txt" || contentType?.startsWith("text/")) return "text";
  if (contentType?.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "image";
  return "other";
}

/** Where a shelf file opens. Documents open on their issue's page; attachments download. */
export function outputHref(file: Pick<WorkMapOutputFile, "source" | "issueIdentifier">, issueIdentifierById?: ReadonlyMap<string, string>) {
  const source = file.source;
  if (!source) return null;
  if (source.type === "attachment") return { href: `/api/attachments/${source.attachmentId}/content`, download: true, internal: false };
  if (source.type === "url") return { href: source.url, download: false, internal: false };
  const issueRef = issueIdentifierById?.get(source.issueId) ?? file.issueIdentifier ?? source.issueId;
  return { href: `/issues/${issueRef}#document-${encodeURIComponent(source.key)}`, download: false, internal: true };
}

function formatDay(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatBytes(bytes: number | null | undefined) {
  if (!bytes) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** First sentence-like line of a document, skipping headings, rules and table rows. */
function firstLine(body: string | null | undefined): string | null {
  if (!body) return null;
  const lines = body.split("\n").map((part) => part.trim()).filter((part) => part.length > 0);
  // Skip headings, table rows, rules, code fences and raw JSON.
  const prose = lines.find((part) => !/^(#|\||-{3,}|```|[{[\]}])/.test(part));
  if (!prose) return null;
  const line = prose.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").replace(/[*_`>]/g, "").trim();
  if (!line) return null;
  return line.length > 180 ? `${line.slice(0, 177)}…` : line;
}

/** Documents that are bookkeeping, not output. */
const HIDDEN_DOCUMENT_KEYS = new Set(["continuation-summary", "plan"]);

export interface ShelfSourceData {
  attachments: IssueAttachment[];
  documents: IssueDocument[];
  workProducts: IssueWorkProduct[];
}

export function buildFallbackOutputs(
  issue: Pick<Issue, "id" | "identifier" | "title">,
  childIssues: Array<Pick<Issue, "id" | "identifier" | "title">>,
  dataByIssueId: ReadonlyMap<string, ShelfSourceData>,
): WorkMapOutputs {
  const sectionFor = (target: Pick<Issue, "id" | "identifier" | "title">, isRoot: boolean) => {
    const data = dataByIssueId.get(target.id);
    if (!data) return null;
    const identifier = target.identifier ?? undefined;
    const files: WorkMapOutputFile[] = [];
    for (const doc of data.documents) {
      if (HIDDEN_DOCUMENT_KEYS.has(doc.key)) continue;
      files.push({
        id: `doc-${doc.id}`.slice(0, 80),
        name: doc.title?.trim() || doc.key,
        kind: /^\s*(```json|[{[])/.test(doc.body ?? "") ? "json" : "md",
        source: { type: "document", issueId: target.id, key: doc.key },
        issueId: target.id,
        issueIdentifier: identifier,
        meta: [identifier, "document", formatDay(doc.updatedAt)].filter(Boolean).join(" · "),
        description: firstLine(doc.body) ?? `The ${doc.key} document on ${identifier ?? "this task"}.`,
      });
    }
    for (const attachment of data.attachments) {
      const name = attachment.originalFilename ?? "Attachment";
      files.push({
        id: `att-${attachment.id}`.slice(0, 80),
        name,
        kind: outputKindFromName(name, attachment.contentType),
        source: { type: "attachment", attachmentId: attachment.id },
        issueId: target.id,
        issueIdentifier: identifier,
        meta: [identifier, formatBytes(attachment.byteSize), formatDay(attachment.createdAt)].filter(Boolean).join(" · "),
        description: `File attached to ${identifier ?? "this task"}.`,
      });
    }
    for (const product of data.workProducts) {
      files.push({
        id: `wp-${product.id}`.slice(0, 80),
        name: product.title,
        kind: product.url ? "link" : "other",
        ...(product.url ? { source: { type: "url" as const, url: product.url } } : {}),
        issueId: target.id,
        issueIdentifier: identifier,
        meta: [identifier, product.type?.replace(/_/g, " "), formatDay(product.createdAt)].filter(Boolean).join(" · "),
        description: product.summary?.trim() || `Produced by ${identifier ?? "this task"}.`,
      });
    }
    if (files.length === 0) return null;
    return {
      id: `sec-${target.id}`.slice(0, 80),
      title: isRoot ? "This task" : target.title.slice(0, 80),
      hint: isRoot ? "files and documents on this task" : `${identifier ?? "sub-task"}`,
      files: files.slice(0, 30),
    };
  };

  const sections = [sectionFor(issue, true), ...childIssues.map((child) => sectionFor(child, false))]
    .filter((section): section is NonNullable<typeof section> => section !== null)
    .slice(0, 12);
  return { sections };
}

export interface ShelfCounts {
  total: number;
  byGroup: Record<OutputFilterGroup, number>;
  sources: number;
}

export function countShelf(outputs: WorkMapOutputs): ShelfCounts {
  const byGroup: Record<OutputFilterGroup, number> = { data: 0, documents: 0, text: 0, images: 0, links: 0 };
  let total = 0;
  for (const section of outputs.sections) {
    for (const file of section.files) {
      byGroup[outputFilterGroup(file.kind)] += 1;
      total += 1;
    }
  }
  return { total, byGroup, sources: outputs.sources?.length ?? 0 };
}
