import { z } from "zod";

/**
 * Work map: a per-issue description of how the work actually happened — who was
 * involved, which skills and steps they used, what each produced, and where the
 * results went. An agent writes it after reading the issue's history (runs,
 * transcripts, sub-tasks, routine hops, documents); the Work Updates agent map
 * and timeline both draw it.
 *
 * It is a graph: lanes (who/where), nodes (what happened), edges (how one thing
 * led to the next).
 */

export const WORK_MAP_VERSION = 1;

export const WORK_MAP_LANE_KINDS = ["routine", "agent", "human", "registry", "external", "system"] as const;
export const WORK_MAP_NODE_KINDS = [
  "trigger",
  "task",
  "skill",
  "step",
  "decision",
  "output",
  "handoff",
  "publish",
  "blocked",
  "result",
] as const;
export const WORK_MAP_NODE_STATUSES = ["done", "failed", "running", "waiting", "skipped"] as const;
export const WORK_MAP_EDGE_KINDS = ["flow", "creates", "uses", "produces", "writes", "retry", "returns"] as const;

export const WORK_MAP_BUILD_STATUSES = ["building", "ready", "failed"] as const;

const id = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/, "ids may use letters, digits, _ . : -");
const text = (max: number) => z.string().trim().min(1).max(max);
const isoDate = z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), "must be an ISO date");

export const workMapLaneSchema = z.object({
  id,
  kind: z.enum(WORK_MAP_LANE_KINDS),
  label: text(120),
  subtitle: z.string().trim().max(160).optional(),
  agentId: z.string().uuid().optional(),
  issueId: z.string().uuid().optional(),
  issueIdentifier: z.string().trim().max(40).optional(),
});

export const workMapNodeSchema = z.object({
  id,
  laneId: id,
  kind: z.enum(WORK_MAP_NODE_KINDS),
  title: text(200),
  /**
   * Plain-English explanation for someone who wasn't there: what this step did, why,
   * and what came out of it (2–4 sentences). Shown in full when the card is opened.
   */
  detail: z.string().trim().max(1500).optional(),
  status: z.enum(WORK_MAP_NODE_STATUSES).optional(),
  at: isoDate.optional(),
  endAt: isoDate.optional(),
  issueId: z.string().uuid().optional(),
  issueIdentifier: z.string().trim().max(40).optional(),
  runId: z.string().uuid().optional(),
  /** Document key, file name, URL or skill key this node refers to. */
  ref: z.string().trim().max(400).optional(),
  /** Short list shown inside the card (e.g. the two companies picked). */
  items: z.array(z.string().trim().min(1).max(160)).max(12).optional(),
});

export const workMapEdgeSchema = z.object({
  from: id,
  to: id,
  kind: z.enum(WORK_MAP_EDGE_KINDS).default("flow"),
  label: z.string().trim().max(80).optional(),
});

export const workMapStatSchema = z.object({
  label: text(80),
  value: text(40),
});

/**
 * Outputs shelf (the issue's Output tab): every file, document and link the work
 * produced, grouped into sections the way a person would explain them, each with a
 * plain description and the numbers worth knowing.
 */
export const WORK_MAP_OUTPUT_KINDS = ["json", "csv", "md", "doc", "pdf", "html", "image", "text", "link", "other"] as const;
export const WORK_MAP_TONES = ["green", "amber", "red", "violet", "sky", "gray"] as const;

const outputSourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("attachment"), attachmentId: z.string().uuid() }),
  z.object({ type: z.literal("document"), issueId: z.string().uuid(), key: z.string().trim().min(1).max(120) }),
  z.object({ type: z.literal("url"), url: z.string().trim().url().max(2000) }),
]);

export const workMapOutputFileSchema = z.object({
  id,
  name: text(200),
  kind: z.enum(WORK_MAP_OUTPUT_KINDS),
  /** Where to open it. Omit only if the file can't be linked. */
  source: outputSourceSchema.optional(),
  issueId: z.string().uuid().optional(),
  issueIdentifier: z.string().trim().max(40).optional(),
  /** Short provenance line, e.g. "Source discovery · Sep 30". */
  meta: z.string().trim().max(160).optional(),
  /** One or two plain sentences: what is in it and why it matters. */
  description: text(600),
  badge: z.object({ label: text(40), tone: z.enum(WORK_MAP_TONES).default("gray") }).optional(),
  /** One short line shown beside the badge in the preview, e.g. "All 58 criteria have at least proxy-level coverage". */
  note: z.string().trim().max(160).optional(),
  /** Headline numbers from inside the file. */
  stats: z.array(workMapStatSchema).max(9).optional(),
  /** Short sections in the preview: a heading with numbers and/or bullet points. */
  highlights: z
    .array(
      z.object({
        title: text(120),
        stats: z.array(workMapStatSchema).max(6).optional(),
        bullets: z.array(text(200)).max(8).optional(),
      }),
    )
    .max(4)
    .optional(),
  /** Which later steps relied on it. */
  usedBy: z
    .array(z.object({ label: text(60), issueIdentifier: z.string().trim().max(40).optional(), tone: z.enum(WORK_MAP_TONES).optional() }))
    .max(6)
    .optional(),
});

/**
 * Report (the Output tab's "Report" mode): a one-page brief an agent writes from every
 * output of the work. Each line can cite the files it came from; a cited file opens in
 * the Files shelf.
 */
const reportRefSchema = z.object({
  label: text(40),
  tone: z.enum(WORK_MAP_TONES).default("gray"),
  /** Id of a file in `outputs.sections[].files`. */
  fileId: id.optional(),
});

const reportPointSchema = z.object({
  text: text(400),
  refs: z.array(reportRefSchema).max(4).optional(),
});

export const workMapReportSchema = z.object({
  /** Shown beside the mode switch, e.g. "Synthesized by the orchestrator from every layer's output · updated Oct 3". */
  byline: z.string().trim().max(160).optional(),
  /** Small heading above the title, e.g. "Qualification brief · as of 2026-09-30". */
  eyebrow: z.string().trim().max(120).optional(),
  title: text(160),
  /** Short code shown after the title, e.g. a taxonomy id. */
  code: z.string().trim().max(40).optional(),
  summary: text(1200),
  summaryRefs: z.array(reportRefSchema).max(4).optional(),
  /** Verdict tiles, e.g. one per layer. `pending` draws a dashed tile for a result not in yet. */
  verdicts: z
    .array(
      z.object({
        label: text(40),
        value: text(60),
        note: z.string().trim().max(80).optional(),
        tone: z.enum(WORK_MAP_TONES).optional(),
        pending: z.boolean().optional(),
      }),
    )
    .max(8)
    .optional(),
  /** "half" sections sit two to a row; "full" take the whole row. */
  sections: z
    .array(
      z.object({
        title: text(80),
        width: z.enum(["half", "full"]).default("half"),
        points: z.array(reportPointSchema).max(10).optional(),
        stats: z.array(workMapStatSchema).max(4).optional(),
        note: reportPointSchema.optional(),
      }),
    )
    .min(1)
    .max(10),
  /** The outputs the brief was written from. */
  builtFrom: z
    .array(
      z.object({
        label: text(120),
        meta: z.string().trim().max(120).optional(),
        /** Two-letter tile, e.g. "L2". */
        short: z.string().trim().max(3).optional(),
        tone: z.enum(WORK_MAP_TONES).optional(),
        fileId: id.optional(),
      }),
    )
    .max(12)
    .optional(),
});

export const workMapOutputsSchema = z.object({
  sections: z
    .array(
      z.object({
        id,
        title: text(80),
        /** e.g. "what the orchestrator kept", "one canonical output per layer". */
        hint: z.string().trim().max(120).optional(),
        files: z.array(workMapOutputFileSchema).min(1).max(30),
      }),
    )
    .max(12),
  /** Primary sources the work cited. */
  sources: z.array(z.object({ label: text(120), url: z.string().trim().url().max(2000).optional() })).max(40).optional(),
  /** The one-page brief shown in the Output tab's Report mode. */
  report: workMapReportSchema.optional(),
});

export const workMapSchema = z
  .object({
    version: z.literal(WORK_MAP_VERSION).default(WORK_MAP_VERSION),
    /** One or two sentences: what this work was and how it went. */
    summary: text(600),
    lanes: z.array(workMapLaneSchema).min(1).max(24),
    nodes: z.array(workMapNodeSchema).min(1).max(80),
    edges: z.array(workMapEdgeSchema).max(160).default([]),
    stats: z.array(workMapStatSchema).max(6).optional(),
    outputs: workMapOutputsSchema.optional(),
  })
  .superRefine((map, ctx) => {
    const laneIds = new Set<string>();
    map.lanes.forEach((lane, index) => {
      if (laneIds.has(lane.id)) ctx.addIssue({ code: "custom", path: ["lanes", index, "id"], message: `duplicate lane id "${lane.id}"` });
      laneIds.add(lane.id);
    });
    const nodeIds = new Set<string>();
    map.nodes.forEach((node, index) => {
      if (nodeIds.has(node.id)) ctx.addIssue({ code: "custom", path: ["nodes", index, "id"], message: `duplicate node id "${node.id}"` });
      nodeIds.add(node.id);
      if (!laneIds.has(node.laneId)) {
        ctx.addIssue({ code: "custom", path: ["nodes", index, "laneId"], message: `unknown lane "${node.laneId}"` });
      }
    });
    map.edges.forEach((edge, index) => {
      if (!nodeIds.has(edge.from)) ctx.addIssue({ code: "custom", path: ["edges", index, "from"], message: `unknown node "${edge.from}"` });
      if (!nodeIds.has(edge.to)) ctx.addIssue({ code: "custom", path: ["edges", index, "to"], message: `unknown node "${edge.to}"` });
      if (edge.from === edge.to) ctx.addIssue({ code: "custom", path: ["edges", index], message: "an edge cannot point at its own node" });
    });
  });

export type WorkMapLaneKind = (typeof WORK_MAP_LANE_KINDS)[number];
export type WorkMapNodeKind = (typeof WORK_MAP_NODE_KINDS)[number];
export type WorkMapNodeStatus = (typeof WORK_MAP_NODE_STATUSES)[number];
export type WorkMapEdgeKind = (typeof WORK_MAP_EDGE_KINDS)[number];
export type WorkMapBuildStatus = (typeof WORK_MAP_BUILD_STATUSES)[number];
export type WorkMapLane = z.infer<typeof workMapLaneSchema>;
export type WorkMapNode = z.infer<typeof workMapNodeSchema>;
export type WorkMapEdge = z.infer<typeof workMapEdgeSchema>;
export type WorkMap = z.infer<typeof workMapSchema>;
export type WorkMapOutputs = z.infer<typeof workMapOutputsSchema>;
export type WorkMapOutputFile = z.infer<typeof workMapOutputFileSchema>;
export type WorkMapReport = z.infer<typeof workMapReportSchema>;
export type WorkMapOutputKind = (typeof WORK_MAP_OUTPUT_KINDS)[number];
export type WorkMapTone = (typeof WORK_MAP_TONES)[number];

/** What GET /issues/:id/work-map returns. */
export interface IssueWorkMapRecord {
  issueId: string;
  status: WorkMapBuildStatus;
  map: WorkMap | null;
  error: string | null;
  buildIssueId: string | null;
  buildIssueIdentifier: string | null;
  builderAgentId: string | null;
  generatedAt: string | null;
  updatedAt: string;
}

export const requestWorkMapBuildSchema = z.object({
  agentId: z.string().uuid().optional(),
  /** Extra guidance from the person asking (what they want the map to show). */
  note: z.string().trim().max(2000).optional(),
});

export const saveWorkMapSchema = z.object({ map: workMapSchema });
