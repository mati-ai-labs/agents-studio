import { and, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import {
  agents,
  assets,
  documentRevisions,
  documents,
  heartbeatRuns,
  issueAttachments,
  issueComments,
  issueDocuments,
  issueReferenceMentions,
  issueWorkMaps,
  issueWorkProducts,
  issues,
  routineRuns,
  routines,
} from "@paperclipai/db";
import {
  workMapSchema,
  type IssueWorkMapRecord,
  type WorkMap,
  type WorkMapBuildStatus,
} from "@paperclipai/shared";
import { badRequest, notFound, unprocessable } from "../errors.js";
import { issueService } from "./issues.js";

export const WORK_MAP_BUILD_ORIGIN_KIND = "work_map_build";

const MAX_TREE_DEPTH = 6;
const MAX_TREE_ISSUES = 60;
const MAX_RUNS = 150;
const TERMINAL_ISSUE_STATUSES = new Set(["done", "cancelled"]);
const DEAD_AGENT_STATUSES = new Set(["terminated"]);

type IssueRow = typeof issues.$inferSelect;
type WorkMapRow = typeof issueWorkMaps.$inferSelect;

export interface WorkMapEvidenceIssue {
  id: string;
  identifier: string | null;
  title: string;
  status: string;
  /** How this issue relates to the one being mapped. */
  relation: "target" | "ancestor" | "child" | "routine_spawned";
  depth: number;
  parentIdentifier: string | null;
  /** For routine-spawned issues: the issue whose webhook/API call started the routine. */
  triggeredByIdentifier: string | null;
  assigneeAgentId: string | null;
  assigneeAgentName: string | null;
  originKind: string;
  routineTitle: string | null;
  createdAt: string;
  completedAt: string | null;
  documents: Array<{ key: string; title: string | null }>;
  files: Array<{ attachmentId: string; name: string; contentType: string | null }>;
  workProducts: Array<{ title: string; url: string | null }>;
}

export interface WorkMapEvidence {
  target: { id: string; identifier: string | null; title: string; companyId: string };
  issues: WorkMapEvidenceIssue[];
  runs: Array<{
    id: string;
    issueIdentifier: string | null;
    agentId: string;
    agentName: string | null;
    status: string;
    startedAt: string | null;
    finishedAt: string | null;
  }>;
  /** Comments and document edits runs in this tree made on issues outside it (e.g. a shared registry). */
  crossIssueWrites: Array<{
    kind: "comment" | "document";
    /** Document key for document edits. */
    documentKey: string | null;
    fromIssueIdentifier: string | null;
    targetIssueId: string;
    targetIssueIdentifier: string | null;
    targetIssueTitle: string;
    runId: string | null;
    excerpt: string;
    at: string;
  }>;
  /** Issues outside the tree that issues in it mention. */
  referencedIssues: Array<{ id: string; identifier: string | null; title: string; mentionedBy: string[] }>;
  truncated: boolean;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function excerpt(body: string, max = 240) {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function workMapService(db: Db) {
  const issuesSvc = issueService(db);

  async function getIssue(issueId: string) {
    const issue = await db.select().from(issues).where(eq(issues.id, issueId)).then((rows) => rows[0] ?? null);
    if (!issue) throw notFound("Issue not found");
    return issue;
  }

  async function getRow(issueId: string) {
    return db.select().from(issueWorkMaps).where(eq(issueWorkMaps.issueId, issueId)).then((rows) => rows[0] ?? null);
  }

  /** A build whose job issue closed without saving a map is reported as failed. */
  async function toRecord(issueId: string, row: WorkMapRow | null): Promise<IssueWorkMapRecord | null> {
    if (!row) return null;
    let status = row.status as WorkMapBuildStatus;
    let error = row.error;
    let buildIssueIdentifier: string | null = null;
    if (row.buildIssueId) {
      const buildIssue = await db
        .select({ identifier: issues.identifier, status: issues.status, updatedAt: issues.updatedAt })
        .from(issues)
        .where(eq(issues.id, row.buildIssueId))
        .then((rows) => rows[0] ?? null);
      buildIssueIdentifier = buildIssue?.identifier ?? null;
      if (status === "building" && (!buildIssue || TERMINAL_ISSUE_STATUSES.has(buildIssue.status))) {
        status = row.map ? "ready" : "failed";
        error ??= buildIssue
          ? `The builder closed ${buildIssue.identifier ?? "its task"} without saving a map.`
          : "The build task was deleted before a map was saved.";
      }
    }
    const parsed = row.map ? workMapSchema.safeParse(row.map) : null;
    return {
      issueId,
      status,
      map: parsed?.success ? parsed.data : null,
      error,
      buildIssueId: row.buildIssueId,
      buildIssueIdentifier,
      builderAgentId: row.builderAgentId,
      generatedAt: iso(row.generatedAt),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function agentNames(companyId: string, ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await db
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(and(eq(agents.companyId, companyId), inArray(agents.id, unique)));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /** Everything the builder agent needs to start: the issue tree, runs, outputs and cross-issue writes. */
  async function collectEvidence(target: IssueRow): Promise<WorkMapEvidence> {
    const companyId = target.companyId;
    const relation = new Map<string, { relation: WorkMapEvidenceIssue["relation"]; depth: number; triggeredBy: string | null }>();
    const rowsById = new Map<string, IssueRow>([[target.id, target]]);
    relation.set(target.id, { relation: "target", depth: 0, triggeredBy: null });
    let truncated = false;

    // Ancestors, for context on where this issue sits.
    let parentId = target.parentId;
    for (let depth = 1; parentId && depth <= 4; depth += 1) {
      const parent = await db.select().from(issues).where(eq(issues.id, parentId)).then((rows) => rows[0] ?? null);
      if (!parent || rowsById.has(parent.id)) break;
      rowsById.set(parent.id, parent);
      relation.set(parent.id, { relation: "ancestor", depth: -depth, triggeredBy: null });
      parentId = parent.parentId;
    }

    // Descendants: sub-tasks plus issues created by routines that tree issues triggered.
    let frontier = [target.id];
    for (let depth = 1; depth <= MAX_TREE_DEPTH && frontier.length > 0; depth += 1) {
      const children = await db
        .select()
        .from(issues)
        .where(and(eq(issues.companyId, companyId), inArray(issues.parentId, frontier), isNull(issues.hiddenAt)));
      const routineChildren = await db
        .select({ issue: issues, callbackIssueId: routineRuns.callbackIssueId })
        .from(issues)
        .innerJoin(routineRuns, sql`${routineRuns.id}::text = ${issues.originRunId}`)
        .where(
          and(
            eq(issues.companyId, companyId),
            eq(issues.originKind, "routine_execution"),
            inArray(routineRuns.callbackIssueId, frontier),
            isNull(issues.hiddenAt),
          ),
        );
      const next: string[] = [];
      const add = (issue: IssueRow, kind: WorkMapEvidenceIssue["relation"], triggeredBy: string | null) => {
        if (rowsById.has(issue.id) || issue.originKind === WORK_MAP_BUILD_ORIGIN_KIND) return;
        if (rowsById.size >= MAX_TREE_ISSUES) {
          truncated = true;
          return;
        }
        rowsById.set(issue.id, issue);
        relation.set(issue.id, { relation: kind, depth, triggeredBy });
        next.push(issue.id);
      };
      for (const child of children) add(child, "child", null);
      for (const { issue, callbackIssueId } of routineChildren) add(issue, "routine_spawned", callbackIssueId);
      frontier = next;
    }

    const treeIds = [...rowsById.keys()];
    const workIds = treeIds.filter((issueId) => relation.get(issueId)!.relation !== "ancestor");

    const [docRows, fileRows, productRows, routineRows] = await Promise.all([
      db
        .select({ issueId: issueDocuments.issueId, key: issueDocuments.key, title: documents.title })
        .from(issueDocuments)
        .innerJoin(documents, eq(documents.id, issueDocuments.documentId))
        .where(inArray(issueDocuments.issueId, workIds)),
      db
        .select({
          issueId: issueAttachments.issueId,
          attachmentId: issueAttachments.id,
          filename: assets.originalFilename,
          contentType: assets.contentType,
        })
        .from(issueAttachments)
        .innerJoin(assets, eq(assets.id, issueAttachments.assetId))
        .where(inArray(issueAttachments.issueId, workIds)),
      db
        .select({ issueId: issueWorkProducts.issueId, title: issueWorkProducts.title, url: issueWorkProducts.url })
        .from(issueWorkProducts)
        .where(inArray(issueWorkProducts.issueId, workIds)),
      db
        .select({ id: routines.id, title: routines.title })
        .from(routines)
        .where(
          inArray(
            routines.id,
            [...rowsById.values()]
              .filter((issue) => issue.originKind === "routine_execution" && issue.originId)
              .map((issue) => issue.originId!)
              .concat(["00000000-0000-0000-0000-000000000000"]),
          ),
        ),
    ]);
    const routineTitle = new Map(routineRows.map((row) => [row.id, row.title]));

    const runRows = await db
      .select({
        id: heartbeatRuns.id,
        agentId: heartbeatRuns.agentId,
        status: heartbeatRuns.status,
        startedAt: heartbeatRuns.startedAt,
        finishedAt: heartbeatRuns.finishedAt,
        issueId: sql<string | null>`${heartbeatRuns.contextSnapshot} ->> 'issueId'`,
      })
      .from(heartbeatRuns)
      .where(
        and(
          eq(heartbeatRuns.companyId, companyId),
          sql`${heartbeatRuns.contextSnapshot} ->> 'issueId' in (${sql.join(workIds.map((value) => sql`${value}`), sql`, `)})`,
        ),
      )
      .orderBy(desc(heartbeatRuns.createdAt))
      .limit(MAX_RUNS);
    if (runRows.length === MAX_RUNS) truncated = true;
    const runIds = runRows.map((run) => run.id);

    const crossWrites = runIds.length > 0
      ? await db
        .select({
          issueId: issueComments.issueId,
          runId: issueComments.createdByRunId,
          body: issueComments.body,
          createdAt: issueComments.createdAt,
          targetIdentifier: issues.identifier,
          targetTitle: issues.title,
        })
        .from(issueComments)
        .innerJoin(issues, eq(issues.id, issueComments.issueId))
        .where(
          and(
            eq(issueComments.companyId, companyId),
            inArray(issueComments.createdByRunId, runIds),
            notInArray(issueComments.issueId, workIds),
          ),
        )
        .orderBy(issueComments.createdAt)
        .limit(40)
      : [];

    const revisionWrites = runIds.length > 0
      ? await db
        .select({
          issueId: issueDocuments.issueId,
          key: issueDocuments.key,
          runId: documentRevisions.createdByRunId,
          summary: documentRevisions.changeSummary,
          revisionNumber: documentRevisions.revisionNumber,
          createdAt: documentRevisions.createdAt,
          targetIdentifier: issues.identifier,
          targetTitle: issues.title,
        })
        .from(documentRevisions)
        .innerJoin(issueDocuments, eq(issueDocuments.documentId, documentRevisions.documentId))
        .innerJoin(issues, eq(issues.id, issueDocuments.issueId))
        .where(
          and(
            eq(documentRevisions.companyId, companyId),
            inArray(documentRevisions.createdByRunId, runIds),
            notInArray(issueDocuments.issueId, workIds),
          ),
        )
        .orderBy(documentRevisions.createdAt)
        .limit(40)
      : [];

    const mentionRows = await db
      .select({
        sourceIssueId: issueReferenceMentions.sourceIssueId,
        targetIssueId: issueReferenceMentions.targetIssueId,
        targetIdentifier: issues.identifier,
        targetTitle: issues.title,
      })
      .from(issueReferenceMentions)
      .innerJoin(issues, eq(issues.id, issueReferenceMentions.targetIssueId))
      .where(
        and(
          eq(issueReferenceMentions.companyId, companyId),
          inArray(issueReferenceMentions.sourceIssueId, workIds),
          notInArray(issueReferenceMentions.targetIssueId, treeIds),
        ),
      )
      .limit(80);

    const names = await agentNames(companyId, [
      ...[...rowsById.values()].map((issue) => issue.assigneeAgentId ?? ""),
      ...runRows.map((run) => run.agentId),
    ]);
    const identifierOf = (issueId: string | null | undefined) => (issueId ? rowsById.get(issueId)?.identifier ?? null : null);
    const runIssueById = new Map(runRows.map((run) => [run.id, run.issueId]));

    const evidenceIssues: WorkMapEvidenceIssue[] = [...rowsById.values()]
      .map((issue) => {
        const meta = relation.get(issue.id)!;
        return {
          id: issue.id,
          identifier: issue.identifier,
          title: issue.title,
          status: issue.status,
          relation: meta.relation,
          depth: meta.depth,
          parentIdentifier: identifierOf(issue.parentId),
          triggeredByIdentifier: identifierOf(meta.triggeredBy),
          assigneeAgentId: issue.assigneeAgentId,
          assigneeAgentName: issue.assigneeAgentId ? names.get(issue.assigneeAgentId) ?? null : null,
          originKind: issue.originKind,
          routineTitle: issue.originKind === "routine_execution" && issue.originId ? routineTitle.get(issue.originId) ?? null : null,
          createdAt: issue.createdAt.toISOString(),
          completedAt: iso(issue.completedAt),
          documents: docRows.filter((row) => row.issueId === issue.id).map((row) => ({ key: row.key, title: row.title })),
          files: fileRows
            .filter((row) => row.issueId === issue.id)
            .map((row) => ({ attachmentId: row.attachmentId, name: row.filename ?? "file", contentType: row.contentType ?? null })),
          workProducts: productRows.filter((row) => row.issueId === issue.id).map((row) => ({ title: row.title, url: row.url })),
        };
      })
      .sort((a, b) => a.depth - b.depth || a.createdAt.localeCompare(b.createdAt));

    const referenced = new Map<string, WorkMapEvidence["referencedIssues"][number]>();
    for (const row of mentionRows) {
      const entry = referenced.get(row.targetIssueId) ?? {
        id: row.targetIssueId,
        identifier: row.targetIdentifier,
        title: row.targetTitle,
        mentionedBy: [],
      };
      const by = identifierOf(row.sourceIssueId) ?? row.sourceIssueId;
      if (!entry.mentionedBy.includes(by)) entry.mentionedBy.push(by);
      referenced.set(row.targetIssueId, entry);
    }

    return {
      target: { id: target.id, identifier: target.identifier, title: target.title, companyId },
      issues: evidenceIssues,
      runs: runRows
        .map((run) => ({
          id: run.id,
          issueIdentifier: identifierOf(run.issueId),
          agentId: run.agentId,
          agentName: names.get(run.agentId) ?? null,
          status: run.status,
          startedAt: iso(run.startedAt),
          finishedAt: iso(run.finishedAt),
        }))
        .reverse(),
      crossIssueWrites: [
        ...crossWrites.map((row) => ({
          kind: "comment" as const,
          documentKey: null,
          fromIssueIdentifier: identifierOf(row.runId ? runIssueById.get(row.runId) ?? null : null),
          targetIssueId: row.issueId,
          targetIssueIdentifier: row.targetIdentifier,
          targetIssueTitle: row.targetTitle,
          runId: row.runId,
          excerpt: excerpt(row.body),
          at: row.createdAt.toISOString(),
        })),
        ...revisionWrites.map((row) => ({
          kind: "document" as const,
          documentKey: row.key,
          fromIssueIdentifier: identifierOf(row.runId ? runIssueById.get(row.runId) ?? null : null),
          targetIssueId: row.issueId,
          targetIssueIdentifier: row.targetIdentifier,
          targetIssueTitle: row.targetTitle,
          runId: row.runId,
          excerpt: excerpt(row.summary ?? `revision ${row.revisionNumber}`),
          at: row.createdAt.toISOString(),
        })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
      referencedIssues: [...referenced.values()],
      truncated,
    };
  }

  async function resolveBuilderAgent(target: IssueRow, requested: string | undefined) {
    const candidates: string[] = [];
    if (requested) candidates.push(requested);
    if (target.assigneeAgentId) candidates.push(target.assigneeAgentId);
    let parentId = target.parentId;
    for (let hops = 0; parentId && hops < 4; hops += 1) {
      const parent = await db
        .select({ parentId: issues.parentId, assigneeAgentId: issues.assigneeAgentId })
        .from(issues)
        .where(eq(issues.id, parentId))
        .then((rows) => rows[0] ?? null);
      if (!parent) break;
      if (parent.assigneeAgentId) candidates.push(parent.assigneeAgentId);
      parentId = parent.parentId;
    }
    for (const candidate of candidates) {
      const agent = await db
        .select({ id: agents.id, status: agents.status, companyId: agents.companyId })
        .from(agents)
        .where(eq(agents.id, candidate))
        .then((rows) => rows[0] ?? null);
      if (!agent || agent.companyId !== target.companyId) {
        if (candidate === requested) throw badRequest("agentId is not an agent in this company");
        continue;
      }
      if (DEAD_AGENT_STATUSES.has(agent.status)) {
        if (candidate === requested) throw badRequest("That agent has been terminated");
        continue;
      }
      return agent.id;
    }
    const fallback = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.companyId, target.companyId), isNull(agents.reportsTo), notInArray(agents.status, [...DEAD_AGENT_STATUSES])))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!fallback) throw unprocessable("No agent is available to build this work map. Pass agentId.");
    return fallback.id;
  }

  return {
    collectEvidence,

    async get(issueId: string) {
      return toRecord(issueId, await getRow(issueId));
    },

    /** Create (or reuse) the builder job for an issue and return it, so the caller can wake the agent. */
    async requestBuild(
      issueId: string,
      input: { agentId?: string; note?: string },
      actor: { userId: string | null; agentId: string | null },
    ) {
      const target = await getIssue(issueId);
      if (target.originKind === WORK_MAP_BUILD_ORIGIN_KIND) throw badRequest("Work map build tasks don't get maps of their own");
      const existing = await getRow(issueId);
      const existingRecord = await toRecord(issueId, existing);
      if (existing?.buildIssueId && existingRecord?.status === "building") {
        return { record: existingRecord, buildIssue: null as IssueRow | null, created: false };
      }

      const builderAgentId = await resolveBuilderAgent(target, input.agentId);
      const evidence = await collectEvidence(target);
      const brief = buildWorkMapBrief({ evidence, note: input.note ?? null });
      const buildIssue = await issuesSvc.create(target.companyId, {
        title: brief.title,
        description: brief.description,
        status: "todo",
        priority: "low",
        projectId: target.projectId,
        goalId: target.goalId,
        assigneeAgentId: builderAgentId,
        originKind: WORK_MAP_BUILD_ORIGIN_KIND,
        originId: target.id,
        requestDepth: 0,
        createdByUserId: actor.userId,
        createdByAgentId: actor.agentId,
      });

      const now = new Date();
      await db
        .insert(issueWorkMaps)
        .values({
          companyId: target.companyId,
          issueId: target.id,
          status: "building",
          buildIssueId: buildIssue.id,
          builderAgentId,
          error: null,
        })
        .onConflictDoUpdate({
          target: issueWorkMaps.issueId,
          set: { status: "building", buildIssueId: buildIssue.id, builderAgentId, error: null, updatedAt: now },
        });
      return { record: (await toRecord(issueId, await getRow(issueId)))!, buildIssue: buildIssue as IssueRow, created: true };
    },

    /** Validate and store a map. Returns zod issues on failure so the agent can fix and retry. */
    async save(issueId: string, rawMap: unknown, actor: { agentId: string | null }) {
      const target = await getIssue(issueId);
      const parsed = workMapSchema.safeParse(rawMap);
      if (!parsed.success) {
        throw unprocessable("Work map failed validation", {
          issues: parsed.error.issues.slice(0, 30).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        });
      }
      const map: WorkMap = parsed.data;
      const now = new Date();
      await db
        .insert(issueWorkMaps)
        .values({
          companyId: target.companyId,
          issueId: target.id,
          status: "ready",
          map: map as unknown as Record<string, unknown>,
          error: null,
          builderAgentId: actor.agentId,
          generatedAt: now,
        })
        .onConflictDoUpdate({
          target: issueWorkMaps.issueId,
          set: {
            status: "ready",
            map: map as unknown as Record<string, unknown>,
            error: null,
            generatedAt: now,
            updatedAt: now,
            ...(actor.agentId ? { builderAgentId: actor.agentId } : {}),
          },
        });
      return (await toRecord(issueId, await getRow(issueId)))!;
    },

    async companyIdForIssue(issueId: string) {
      return (await getIssue(issueId)).companyId;
    },
  };
}

function issueLine(issue: WorkMapEvidenceIssue) {
  const bits = [
    `**${issue.identifier ?? issue.id}** — ${issue.title}`,
    `status ${issue.status}`,
    issue.assigneeAgentName ? `assignee ${issue.assigneeAgentName} (\`${issue.assigneeAgentId}\`)` : null,
    issue.relation === "child" && issue.parentIdentifier ? `sub-task of ${issue.parentIdentifier}` : null,
    issue.relation === "routine_spawned" ? `created by a routine that ${issue.triggeredByIdentifier ?? "a tree issue"} triggered` : null,
    issue.routineTitle ? `routine run of “${issue.routineTitle}”` : null,
    `created ${issue.createdAt}`,
    issue.completedAt ? `completed ${issue.completedAt}` : null,
    `id \`${issue.id}\``,
  ].filter(Boolean);
  const outputs = [
    ...issue.documents.map((doc) => `document \`${doc.key}\`${doc.title ? ` (“${doc.title}”)` : ""}`),
    ...issue.files.map((file) => `file ${file.name} (attachment \`${file.attachmentId}\`${file.contentType ? `, ${file.contentType}` : ""})`),
    ...issue.workProducts.map((product) => `work product “${product.title}”${product.url ? ` ${product.url}` : ""}`),
  ];
  return `- ${bits.join(" · ")}${outputs.length ? `\n  - outputs: ${outputs.join("; ")}` : ""}`;
}

const EXAMPLE_MAP = {
  version: 1,
  summary:
    "The weekly YC scan routine logged THE-1440; the YC analysis agent used two skills to list fast-growing YC companies, scored them, and ran Slipstream on the two worth it (MD Hub, Ember). Each Slipstream run handed its partner list to a child that wrote it into the THE-1409 venture registry.",
  lanes: [
    { id: "routine", kind: "routine", label: "Weekly YC & emerging venture scan", subtitle: "Routine · Mondays" },
    { id: "yc", kind: "agent", label: "YC Analysis Agent", issueIdentifier: "THE-1440" },
    { id: "slip", kind: "agent", label: "Slipstream runs", subtitle: "THE-1441 · THE-1442" },
    { id: "pub", kind: "agent", label: "Registry publishers", subtitle: "THE-1443 · THE-1444" },
    { id: "registry", kind: "registry", label: "Venture pipeline registry", issueIdentifier: "THE-1409" },
  ],
  nodes: [
    { id: "fire", laneId: "routine", kind: "trigger", title: "Weekly scan started", at: "2026-12-15T09:00:00Z", detail: "The weekly YC & Emerging Ventures Scan routine ran on its Monday schedule and opened a task for this week's scan." },
    { id: "t1440", laneId: "yc", kind: "task", title: "Weekly YC & Emerging Ventures Scan", issueIdentifier: "THE-1440", status: "done", detail: "The YC Analysis Agent took this week's scan: find fast-growing young YC companies worth a closer look as possible partners." },
    { id: "s1", laneId: "yc", kind: "skill", title: "emerging-ventures-scan", ref: "emerging-venture-scan", detail: "The agent's playbook for finding and filtering promising YC companies: which batches to pull, how to spot real growth, and how to rank them." },
    { id: "s2", laneId: "yc", kind: "skill", title: "slipstream-startup-innovation", ref: "slipstream-startup-innovation", detail: "The playbook for a deep dive on one company: map who it competes with, which incumbents could partner with it, and the pain points they share." },
    { id: "list", laneId: "yc", kind: "output", title: "Listed fast-growing YC companies", ref: "yc-companies", detail: "Pulled the last 11 YC batches and kept the companies with real traction. Saved the list as this week's report so the shortlist can be traced back." },
    { id: "score", laneId: "yc", kind: "step", title: "Scored the shortlisted companies", detail: "Rated each shortlisted company on growth, fit with our bets and partner potential. Healthcare admin came out as this week's strongest theme." },
    { id: "pick", laneId: "yc", kind: "decision", title: "Picked 2 companies for a deep dive", items: ["MD Hub", "Ember"], detail: "Only mdhub and Ember scored high enough to be worth a full Slipstream deep dive, so the agent started one for each." },
    { id: "t1442", laneId: "slip", kind: "task", title: "Deep dive on mdhub", issueIdentifier: "THE-1442", status: "done", detail: "Researched mdhub's market and listed the established companies that could partner with it, along with the problems they'd solve together." },
    { id: "t1441", laneId: "slip", kind: "task", title: "Deep dive on Ember", issueIdentifier: "THE-1441", status: "done", detail: "Researched Ember's market and listed the established companies that could partner with it, along with the problems they'd solve together." },
    { id: "p1442", laneId: "slip", kind: "output", title: "mdhub partner candidates", detail: "15 possible partners for mdhub, each with why it fits, the first ask, and a contact to approach." },
    { id: "p1441", laneId: "slip", kind: "output", title: "Ember partner candidates", detail: "14 possible partners for Ember, each with why it fits, the first ask, and a contact to approach." },
    { id: "t1443", laneId: "pub", kind: "publish", title: "Added mdhub's partners to the registry", issueIdentifier: "THE-1443", status: "done", detail: "The deep dive didn't have permission to edit the shared registry, so a helper task with access added mdhub's partners and pain points to it." },
    { id: "t1444", laneId: "pub", kind: "publish", title: "Added Ember's partners to the registry", issueIdentifier: "THE-1444", status: "done", detail: "Same for Ember: a helper task with registry access merged Ember's partners and pain points into it." },
    { id: "reg", laneId: "registry", kind: "result", title: "Registry updated with both companies", issueIdentifier: "THE-1409", detail: "The shared Partner & Pain-Point Registry now includes the new partners and pain points from both deep dives, ready for the venture pipeline." },
  ],
  edges: [
    { from: "fire", to: "t1440", kind: "creates" },
    { from: "t1440", to: "s1", kind: "uses" },
    { from: "t1440", to: "s2", kind: "uses" },
    { from: "s1", to: "list", kind: "produces" },
    { from: "list", to: "score", kind: "flow" },
    { from: "score", to: "pick", kind: "flow" },
    { from: "pick", to: "t1442", kind: "creates", label: "MD Hub" },
    { from: "pick", to: "t1441", kind: "creates", label: "Ember" },
    { from: "t1442", to: "p1442", kind: "produces" },
    { from: "t1441", to: "p1441", kind: "produces" },
    { from: "p1442", to: "t1443", kind: "creates", label: "no registry access" },
    { from: "p1441", to: "t1444", kind: "creates", label: "no registry access" },
    { from: "t1443", to: "reg", kind: "writes" },
    { from: "t1444", to: "reg", kind: "writes" },
  ],
  outputs: {"sections": [{"id": "final", "title": "Final record", "hint": "what the YC Analysis Agent kept", "files": [{"id": "report", "name": "Weekly YC scan report", "kind": "md", "source": {"type": "document", "issueId": "<THE-1440 uuid>", "key": "report"}, "issueIdentifier": "THE-1440", "meta": "YC Analysis Agent \u00b7 Dec 21", "description": "This week's scan: what changed in the YC batches, the bets table, and why mdhub and Ember got deep dives.", "badge": {"label": "2 deep dives", "tone": "violet"}, "stats": [{"value": "11", "label": "YC batches pulled"}, {"value": "8", "label": "candidates screened"}], "highlights": [{"title": "Strongest new theme", "bullets": ["Healthcare admin: 3 of 6 screened companies show Tier A evidence"]}], "usedBy": [{"label": "mdhub deep dive", "issueIdentifier": "THE-1442", "tone": "green"}]}]}, {"id": "deep", "title": "Deep dives", "hint": "one Slipstream analysis per company picked", "files": [{"id": "mdhub-partners", "name": "mdhub partner candidates", "kind": "md", "source": {"type": "document", "issueId": "<THE-1442 uuid>", "key": "partner-candidates"}, "issueIdentifier": "THE-1442", "description": "15 established companies that could partner with mdhub, each with why it fits and the first ask.", "badge": {"label": "Validation 16/25", "tone": "amber"}}]}], "sources": [{"label": "YC directory (yc-oss)", "url": "https://yc-oss.github.io/api/"}], "report": {"byline": "Written by the YC Analysis Agent from this week's scan and both deep dives \u00b7 Dec 21", "eyebrow": "Weekly scan brief \u00b7 week 2", "title": "YC & emerging ventures, week of Dec 21", "summary": "Healthcare admin and billing is the strongest new bet. mdhub and Ember got full deep dives; both look credible but neither has proven paying customers at scale yet.", "verdicts": [{"label": "mdhub", "value": "16 / 25", "note": "validation score", "tone": "amber"}, {"label": "Ember", "value": "15 / 25", "note": "validation score", "tone": "amber"}, {"label": "Registry", "value": "Updated", "note": "29 partner rows", "tone": "green"}], "sections": [{"title": "Why it's interesting", "points": [{"text": "3 of 6 screened healthcare-admin companies show real customer proof", "refs": [{"label": "Scan \u00b7 THE-1440", "tone": "violet", "fileId": "report"}]}]}, {"title": "Watch-outs", "points": [{"text": "Funding data was thin this week; the funding feed was unavailable", "refs": [{"label": "Scan \u00b7 THE-1440", "tone": "violet", "fileId": "report"}]}]}, {"title": "Snapshot", "width": "full", "stats": [{"value": "11", "label": "YC batches pulled"}, {"value": "8", "label": "companies screened"}]}], "builtFrom": [{"label": "Weekly YC scan report", "meta": "THE-1440 \u00b7 this week", "short": "SC", "tone": "violet", "fileId": "report"}, {"label": "mdhub partner candidates", "meta": "THE-1442 \u00b7 15 partners", "short": "MD", "tone": "green", "fileId": "mdhub-partners"}]}},
  stats: [
    { label: "Companies scored", value: "14" },
    { label: "Slipstream runs", value: "2" },
    { label: "Ventures added", value: "9" },
  ],
};

/** The brief handed to the builder agent as its task description. */
export function buildWorkMapBrief(input: { evidence: WorkMapEvidence; note: string | null }) {
  const { evidence, note } = input;
  const target = evidence.target;
  const ref = target.identifier ?? target.id;
  const api = "$PAPERCLIP_API_URL/api";
  const auth = `-H "Authorization: Bearer $PAPERCLIP_API_KEY"`;
  const work = evidence.issues.filter((issue) => issue.relation !== "ancestor");
  const ancestors = evidence.issues.filter((issue) => issue.relation === "ancestor");

  const runLines = evidence.runs.length
    ? evidence.runs
      .map((run) => `- \`${run.id}\` · ${run.issueIdentifier ?? "?"} · ${run.agentName ?? run.agentId} · ${run.status} · ${run.startedAt ?? "not started"} → ${run.finishedAt ?? "—"}`)
      .join("\n")
    : "- (no runs recorded)";
  const writeLines = evidence.crossIssueWrites.length
    ? evidence.crossIssueWrites
      .map((write) => `- ${write.fromIssueIdentifier ?? "a run"} ${write.kind === "document" ? `edited document \`${write.documentKey}\` on` : "commented on"} **${write.targetIssueIdentifier ?? write.targetIssueId}** (“${write.targetIssueTitle}”) at ${write.at}${write.runId ? ` in run \`${write.runId}\`` : ""}: “${write.excerpt}”`)
      .join("\n")
    : "- (none found)";
  const referenceLines = evidence.referencedIssues.length
    ? evidence.referencedIssues
      .map((issue) => `- **${issue.identifier ?? issue.id}** “${issue.title}” — mentioned by ${issue.mentionedBy.join(", ")} (id \`${issue.id}\`)`)
      .join("\n")
    : "- (none)";

  return {
    title: `Build work map for ${ref}`,
    description: `Build the **work map** for **${ref}** (“${target.title}”): a structured account of how this work actually happened, which the Work Updates **Agent map** and **Timeline** will draw. Read the history, work out the real story, write it as JSON, and save it.

${note ? `## What the requester wants to see\n\n${note}\n\n` : ""}## What a good map shows

Not just the issue tree. Show the real sequence of work:
- **What started it**: a routine firing, a person asking, a parent task delegating.
- **Who worked on it**: each agent or person, and the issue they worked in.
- **Which skills they used**: read the run transcripts, and look for skills loaded or invoked.
- **The meaningful steps and decisions**: "scored 14 companies", "picked 2: MD Hub, Ember", "blocked 2 days on a 401", "a person replied 'retry'".
- **What each step produced**: documents, files, lists, partner candidates.
- **Where results went**: child tasks created, routine webhooks called, writes into other issues such as a shared registry, and the final result.
- **What failed or got retried**, and **why work was handed on** (e.g. "no registry access").

Leave out chatter: heartbeats with no progress, status pings, duplicate comments. If you can't confirm something from the history, leave it out rather than guessing.

## Write for people who weren't there

This map is how people **understand what happened**. They are not engineers and don't know how Agent Studio works inside. So:

- **Every node needs a \`detail\`: 2–4 plain-English sentences** saying what this step actually did, why, and what came out of it, with the specifics (names, counts, findings, decisions). For example: *"Read the YC directory for the last 11 batches and kept companies growing fastest in healthcare admin. Ended with a shortlist of 8 to score."* Not: *"Run ea4fd018 succeeded; wrote document report."*
- **Titles are short, plain actions**: "Scored the 8 shortlisted companies", not "Step: score".
- **No platform jargon** in titles, details or edge labels: no runs, heartbeats, checkouts, wakeups, API calls, status codes, document keys, issue statuses, or IDs in prose. Say "didn't have permission to edit the registry", not "403". Say "saved the company list as a report", not "upserted document \`report\`". (Issue identifiers go in \`issueIdentifier\`, file or document names in \`ref\`, and run ids in \`runId\`; the UI shows those separately.)
- **\`items\`** are only for short lists that matter at a glance (companies picked, files produced): at most 6, each a few words.
- **Edge labels** are a few plain words ("mdhub", "no registry access"), or leave them out.

## Evidence collected for you

### Issues in this work${evidence.truncated ? " (truncated — the tree is large; focus on what matters)" : ""}
${work.map(issueLine).join("\n")}
${ancestors.length ? `\n### Where it sits (ancestors)\n${ancestors.map(issueLine).join("\n")}\n` : ""}
### Agent runs (oldest first)
${runLines}

### Writes into other issues
${writeLines}

### Other issues this work mentions
${referenceLines}

## How to dig in

\`\`\`sh
curl -s ${auth} "${api}/issues/<id>"                    # an issue, with description
curl -s ${auth} "${api}/issues/<id>/comments"           # its thread
curl -s ${auth} "${api}/issues/<id>/documents/<key>"    # a document it produced
curl -s ${auth} "${api}/issues/<id>/runs"               # runs that worked on it
curl -s ${auth} "${api}/heartbeat-runs/<runId>/log?limitBytes=200000"   # a run transcript (skills, tool calls, reasoning)
\`\`\`

Read the transcripts of the main runs. That's where you'll find the skills used and the steps taken.

## The map format

\`\`\`ts
{
  version: 1,
  summary: string,                // 1–2 sentences: what this work was and how it went
  lanes: Array<{                  // rows in the timeline: who/where things happen (max 24)
    id: string,                   // short id: letters, digits, _ . : -
    kind: "routine" | "agent" | "human" | "registry" | "external" | "system",
    label: string,                // e.g. "YC Analysis Agent", "Venture pipeline registry"
    subtitle?: string, agentId?: uuid, issueId?: uuid, issueIdentifier?: string
  }>,
  nodes: Array<{                  // what happened (max 80)
    id: string, laneId: string,
    kind: "trigger" | "task" | "skill" | "step" | "decision" | "output" | "handoff" | "publish" | "blocked" | "result",
    title: string,                // short plain action, e.g. "Scored the 8 shortlisted companies"
    detail: string,               // 2–4 plain-English sentences: what it did, why, what came out
    status?: "done" | "failed" | "running" | "waiting" | "skipped",
    at?: ISO date, endAt?: ISO date,
    issueId?: uuid, issueIdentifier?: string, runId?: uuid,
    ref?: string,                 // document key, file name, URL or skill key
    items?: string[]              // short list shown in the card, e.g. ["MD Hub", "Ember"]
  }>,
  edges: Array<{                  // how one thing led to the next
    from: nodeId, to: nodeId,
    kind: "flow" | "creates" | "uses" | "produces" | "writes" | "retry" | "returns",
    label?: string
  }>,
  stats?: Array<{ label: string, value: string }>   // up to 6 headline numbers
}
\`\`\`

Edges must point at node ids that exist; nodes must use lane ids that exist. Put nodes in the order things happened. Use the real issue ids and run ids from the evidence above so the cards link through.

### Example: a routine-driven scan that fans out and writes to a registry

\`\`\`json
${JSON.stringify(EXAMPLE_MAP, null, 2)}
\`\`\`

## The outputs shelf (\`outputs\`)

The issue's **Output tab** shows everything this work produced as a shelf of files. Fill \`outputs\` so a person can find what matters and understand it without opening every file:

- **\`sections\`**: group files the way you'd explain them, in the order they matter, e.g. "Final record" (what the lead kept), "Source discovery", "Layer results", "Deep dives", "Registry updates". Give each section a short \`hint\` ("one canonical output per layer").
- **Every file** gets:
  - \`name\`;
  - \`kind\`: json, csv, md, doc, pdf, html, image, text, link or other;
  - \`source\` so it opens: \`{ "type": "attachment", "attachmentId": "<id>" }\`, \`{ "type": "document", "issueId": "<issue uuid>", "key": "<document key>" }\` or \`{ "type": "url", "url": "…" }\`. Use the ids from the evidence above.
  - \`issueIdentifier\` and a short \`meta\` line ("Source discovery · Sep 30").
  - A plain-English \`description\` of what is inside and why it matters ("58 criteria, 25 sources and 24 documented gaps for the whole niche").
- **Open the important files** and pull out what a reader wants at a glance:
  - a \`badge\` for the verdict ("PASS", "Partial coverage", "Tier A"; tone green/amber/red/violet/sky/gray), and a short \`note\` that goes beside it ("All 58 criteria have at least proxy-level coverage");
  - \`stats\` (headline numbers);
  - \`highlights\` (a heading with numbers or up to 8 short bullets, e.g. "Biggest gaps");
  - \`usedBy\` (later steps that relied on it).
- **Leave out noise**: continuation summaries, scratch notes and duplicate older copies (mention them in the kept file's description instead, e.g. "one older copy hidden").
- **\`sources\`**: the primary sources the work cited (label + url), if any.

## The report (\`outputs.report\`)

The Output tab's **Report** mode is a one-page brief written from every output above, for someone deciding what to do next. Read the outputs (not just their names) and write:

- \`title\` (what was assessed), an optional \`code\` (e.g. a taxonomy id), an \`eyebrow\` ("Qualification brief · as of 2026-09-30") and a \`byline\` ("Synthesized by the orchestrator from every layer's output · updated Oct 3").
- \`summary\`: two or three sentences on what this is and who it matters to.
- \`verdicts\`: one tile per verdict the work reached (label, value, short note, tone). Results that aren't in yet get \`"pending": true\` with a placeholder value.
- \`sections\`: the substance, in plain English. Usually "Why it's interesting" and "Watch-outs" (half width, side by side), a full-width snapshot of the key numbers (\`stats\` + a \`note\` on how far to trust them), then "Data gaps" and "Next steps" (half width). Each point is one sentence.
- **Cite everything**: every point gets \`refs\`, chips naming where it came from ("L2 · SEA-444", tone matching that layer) with the \`fileId\` of that file in \`outputs.sections\`. Don't state anything the outputs don't support.
- \`builtFrom\`: the outputs the brief draws on (label, meta, a 2-letter \`short\` and tone, \`fileId\`).

Same writing rules as the map: plain English, no platform jargon.

## Save it

\`\`\`sh
curl -s -X PUT ${auth} -H "Content-Type: application/json" \\
  "${api}/issues/${target.id}/work-map" \\
  --data @work-map-body.json        # body: { "map": { ...the map... } }
\`\`\`

If the response lists validation issues, fix them and PUT again. When it saves (HTTP 200), comment on this task with the map's summary and mark this task **done**. Don't change ${ref} or any other issue; your only output is the map.`,
  };
}
