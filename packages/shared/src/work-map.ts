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

export const workMapSchema = z
  .object({
    version: z.literal(WORK_MAP_VERSION).default(WORK_MAP_VERSION),
    /** One or two sentences: what this work was and how it went. */
    summary: text(600),
    lanes: z.array(workMapLaneSchema).min(1).max(24),
    nodes: z.array(workMapNodeSchema).min(1).max(80),
    edges: z.array(workMapEdgeSchema).max(160).default([]),
    stats: z.array(workMapStatSchema).max(6).optional(),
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
