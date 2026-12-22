import { Router, type Request } from "express";
import type { Db } from "@paperclipai/db";
import { normalizeIssueIdentifier, requestWorkMapBuildSchema, saveWorkMapSchema } from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { accessService, heartbeatService, issueService, logActivity } from "../services/index.js";
import { queueIssueAssignmentWakeup } from "../services/issue-assignment-wakeup.js";
import { workMapService } from "../services/work-maps.js";
import { assertCompanyAccess, getAccessibleResource, getActorInfo, hasCompanyAccess } from "./authz.js";

/**
 * Work maps: agent-built descriptions of how an issue's work happened, drawn by the
 * Work Updates agent map and timeline.
 *
 *   GET  /issues/:id/work-map         the stored map and build status (null if never built)
 *   POST /issues/:id/work-map/build   assign a builder agent a task to (re)build it
 *   PUT  /issues/:id/work-map         save a map (the builder agent calls this)
 */
export function workMapRoutes(db: Db, opts: { pluginWorkerManager?: unknown } = {}) {
  const router = Router();
  const issueSvc = issueService(db);
  const access = accessService(db);
  const maps = workMapService(db);
  const heartbeat = heartbeatService(db, { pluginWorkerManager: opts.pluginWorkerManager as never });

  async function resolveIssueByRef(rawId: string) {
    const identifier = normalizeIssueIdentifier(rawId);
    return identifier ? issueSvc.getByIdentifier(identifier) : issueSvc.getById(rawId);
  }

  async function loadIssue(req: Request, res: Parameters<typeof getAccessibleResource>[1], action: "issue:read" | "issue:update") {
    const issue = await getAccessibleResource(req, res, resolveIssueByRef(req.params.id as string), "Issue not found");
    if (!issue) return null;
    if (!hasCompanyAccess(req, issue.companyId)) {
      res.status(404).json({ error: "Issue not found" });
      return null;
    }
    assertCompanyAccess(req, issue.companyId);
    const decision = await access.decide({
      actor: req.actor,
      action: "issue:read",
      resource: {
        type: "issue",
        companyId: issue.companyId,
        issueId: issue.id,
        projectId: issue.projectId,
        parentIssueId: issue.parentId,
        assigneeAgentId: issue.assigneeAgentId,
        assigneeUserId: issue.assigneeUserId,
        status: issue.status,
      },
    });
    if (!decision.allowed) {
      res.status(403).json({ error: `This issue is outside this actor's authorization boundary (${action})` });
      return null;
    }
    return issue;
  }

  router.get("/issues/:id/work-map", async (req, res) => {
    const issue = await loadIssue(req, res, "issue:read");
    if (!issue) return;
    res.json(await maps.get(issue.id));
  });

  router.post("/issues/:id/work-map/build", validate(requestWorkMapBuildSchema), async (req, res) => {
    const issue = await loadIssue(req, res, "issue:read");
    if (!issue) return;
    const actor = getActorInfo(req);
    const result = await maps.requestBuild(issue.id, req.body, {
      userId: actor.actorType === "user" ? actor.actorId : null,
      agentId: actor.agentId ?? null,
    });
    if (result.created && result.buildIssue) {
      await logActivity(db, {
        companyId: issue.companyId,
        actorType: actor.actorType,
        actorId: actor.actorId,
        agentId: actor.agentId,
        runId: actor.runId,
        action: "issue.work_map_build_requested",
        entityType: "issue",
        entityId: issue.id,
        details: { buildIssueId: result.buildIssue.id, builderAgentId: result.record.builderAgentId },
      });
      void queueIssueAssignmentWakeup({
        heartbeat,
        issue: result.buildIssue,
        reason: "issue_assigned",
        mutation: "create",
        contextSource: "work_map.build",
        requestedByActorType: actor.actorType,
        requestedByActorId: actor.actorId,
      });
    }
    res.status(result.created ? 201 : 200).json(result.record);
  });

  router.put("/issues/:id/work-map", validate(saveWorkMapSchema), async (req, res) => {
    const issue = await loadIssue(req, res, "issue:update");
    if (!issue) return;
    const actor = getActorInfo(req);
    const record = await maps.save(issue.id, req.body.map, { agentId: actor.agentId ?? null });
    await logActivity(db, {
      companyId: issue.companyId,
      actorType: actor.actorType,
      actorId: actor.actorId,
      agentId: actor.agentId,
      runId: actor.runId,
      action: "issue.work_map_saved",
      entityType: "issue",
      entityId: issue.id,
      details: { nodes: record.map?.nodes.length ?? 0, lanes: record.map?.lanes.length ?? 0 },
    });
    res.json(record);
  });

  return router;
}
