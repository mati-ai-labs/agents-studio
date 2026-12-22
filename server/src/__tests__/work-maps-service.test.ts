import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  agents,
  companies,
  createDb,
  documentRevisions,
  documents,
  heartbeatRuns,
  issueDocuments,
  issueWorkMaps,
  issues,
  routines,
} from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { buildWorkMapBrief, workMapService, WORK_MAP_BUILD_ORIGIN_KIND } from "../services/work-maps.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

const validMap = {
  version: 1,
  summary: "Routine logged the scan; two Slipstream runs wrote rows into the registry through child tasks.",
  lanes: [
    { id: "yc", kind: "agent", label: "YC Analysis Agent" },
    { id: "registry", kind: "registry", label: "Registry" },
  ],
  nodes: [
    { id: "scan", laneId: "yc", kind: "task", title: "Weekly scan", status: "done" },
    { id: "skill", laneId: "yc", kind: "skill", title: "emerging-ventures-scan" },
    { id: "reg", laneId: "registry", kind: "result", title: "Rows added" },
  ],
  edges: [
    { from: "scan", to: "skill", kind: "uses" },
    { from: "scan", to: "reg", kind: "writes" },
  ],
};

describeEmbeddedPostgres("workMapService", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-work-maps-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterEach(async () => {
    await db.delete(issueWorkMaps);
    await db.delete(issueDocuments);
    await db.delete(documentRevisions);
    await db.delete(documents);
    await db.delete(heartbeatRuns);
    await db.delete(issues);
    await db.delete(routines);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seed() {
    const companyId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "Mati",
      issuePrefix: `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    const agent = (name: string) => ({
      id: randomUUID(),
      companyId,
      name,
      role: "engineer",
      status: "active",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    });
    const yc = agent("YC Analysis Agent");
    const mapper = agent("Market → Concept Mapper");
    await db.insert(agents).values([yc, mapper]);
    const routineId = randomUUID();
    await db.insert(routines).values({ id: routineId, companyId, title: "Weekly YC & Emerging Ventures Scan" });

    const issue = (identifier: string, extra: Partial<typeof issues.$inferInsert>) => ({
      id: randomUUID(),
      companyId,
      identifier,
      title: identifier,
      status: "done",
      priority: "medium",
      ...extra,
    });
    const registry = issue("THE-1409", { title: "Partner & Pain-Point Registry", status: "blocked", assigneeAgentId: mapper.id });
    const scan = issue("THE-1440", { title: "Weekly YC scan", assigneeAgentId: yc.id, originKind: "routine_execution", originId: routineId });
    const ember = issue("THE-1441", { title: "Slipstream: Ember", parentId: scan.id, assigneeAgentId: yc.id });
    const mdhub = issue("THE-1442", { title: "Slipstream: mdhub", parentId: scan.id, assigneeAgentId: yc.id });
    const apply = issue("THE-1443", { title: "Apply mdhub rows", parentId: mdhub.id, assigneeAgentId: mapper.id });
    for (const row of [registry, scan, ember, mdhub, apply]) await db.insert(issues).values(row);

    const applyRunId = randomUUID();
    await db.insert(heartbeatRuns).values([
      { id: randomUUID(), companyId, agentId: yc.id, invocationSource: "manual", status: "succeeded", contextSnapshot: { issueId: scan.id } },
      { id: applyRunId, companyId, agentId: mapper.id, invocationSource: "manual", status: "succeeded", contextSnapshot: { issueId: apply.id } },
    ]);

    // The grandchild edits the registry's `partners` document.
    const documentId = randomUUID();
    const revisionId = randomUUID();
    await db.insert(documents).values({
      id: documentId,
      companyId,
      title: "partners",
      format: "markdown",
      latestBody: "rows",
      latestRevisionId: revisionId,
      latestRevisionNumber: 8,
    });
    await db.insert(documentRevisions).values({
      id: revisionId,
      companyId,
      documentId,
      revisionNumber: 8,
      format: "markdown",
      body: "rows",
      changeSummary: "Apply THE-1442 mdhub registry-update rows (via THE-1443)",
      createdByAgentId: mapper.id,
      createdByRunId: applyRunId,
    });
    await db.insert(issueDocuments).values({ companyId, issueId: registry.id, documentId, key: "partners" });
    return { companyId, yc, mapper, registry, scan, ember, mdhub, apply };
  }

  it("collects the tree, the routine, runs and writes into the registry", async () => {
    const { scan, registry } = await seed();
    const svc = workMapService(db);
    const [target] = await db.select().from(issues).where(eq(issues.id, scan.id));
    const evidence = await svc.collectEvidence(target!);

    expect(evidence.issues.map((issue) => [issue.identifier, issue.relation])).toEqual([
      ["THE-1440", "target"],
      ["THE-1441", "child"],
      ["THE-1442", "child"],
      ["THE-1443", "child"],
    ]);
    expect(evidence.issues[0]!.routineTitle).toBe("Weekly YC & Emerging Ventures Scan");
    expect(evidence.runs).toHaveLength(2);
    expect(evidence.crossIssueWrites).toEqual([
      expect.objectContaining({
        kind: "document",
        documentKey: "partners",
        fromIssueIdentifier: "THE-1443",
        targetIssueId: registry.id,
        targetIssueIdentifier: "THE-1409",
        excerpt: "Apply THE-1442 mdhub registry-update rows (via THE-1443)",
      }),
    ]);

    const brief = buildWorkMapBrief({ evidence, note: null });
    expect(brief.title).toBe("Build work map for THE-1440");
    expect(brief.description).toContain("THE-1443 edited document `partners` on **THE-1409**");
    expect(brief.description).toContain(`/issues/${scan.id}/work-map`);
  });

  it("assigns the build to the issue's agent, then stores a valid map", async () => {
    const { scan, yc } = await seed();
    const svc = workMapService(db);

    const { record, buildIssue, created } = await svc.requestBuild(scan.id, {}, { userId: "user-1", agentId: null });
    expect(created).toBe(true);
    expect(record.status).toBe("building");
    expect(buildIssue!.assigneeAgentId).toBe(yc.id);
    expect(buildIssue!.originKind).toBe(WORK_MAP_BUILD_ORIGIN_KIND);
    expect(buildIssue!.parentId).toBeNull();

    // Asking again while it builds reuses the same task.
    const again = await svc.requestBuild(scan.id, {}, { userId: "user-1", agentId: null });
    expect(again.created).toBe(false);
    expect(again.record.buildIssueId).toBe(buildIssue!.id);

    await expect(svc.save(scan.id, { ...validMap, edges: [{ from: "scan", to: "missing", kind: "flow" }] }, { agentId: yc.id }))
      .rejects.toMatchObject({ status: 422 });

    const saved = await svc.save(scan.id, validMap, { agentId: yc.id });
    expect(saved.status).toBe("ready");
    expect(saved.map?.nodes).toHaveLength(3);
    expect((await svc.get(scan.id))?.map?.summary).toContain("Slipstream");
  });

  it("reports a build that closed without saving as failed", async () => {
    const { scan } = await seed();
    const svc = workMapService(db);
    const { buildIssue } = await svc.requestBuild(scan.id, {}, { userId: "user-1", agentId: null });
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, buildIssue!.id));
    const record = await svc.get(scan.id);
    expect(record?.status).toBe("failed");
    expect(record?.error).toContain("without saving a map");
  });
});
