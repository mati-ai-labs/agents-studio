import { Router, type Request } from "express";
import type { Db } from "@paperclipai/db";
import { logActivity } from "../services/index.js";
import { registriesService, type RegistryActor, type RegistryRow } from "../services/registries.js";
import { assertBoard, assertCompanyAccess, getActorInfo } from "./authz.js";
import { badRequest, forbidden } from "../errors.js";

/** Board members and agents of the company may read and write registries; hard deletes are board-only. */
export function canUseRegistries(req: Request) {
  return req.actor.type === "board" || req.actor.type === "agent";
}

function body(req: Request) {
  return (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<string, unknown>;
}

function actorOf(req: Request): RegistryActor {
  const info = getActorInfo(req);
  return {
    userId: req.actor.type === "board" ? req.actor.userId ?? null : null,
    agentId: req.actor.type === "agent" ? req.actor.agentId ?? null : null,
    runId: info.runId ?? null,
  };
}

/** `?filter.status=Probe&filter.status=Commit` -> { status: ["Probe", "Commit"] } */
export function parseEntryFilters(query: Record<string, unknown>) {
  const filters: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(query)) {
    if (name.startsWith("filter.")) filters[name.slice("filter.".length)] = value;
  }
  const nested = query.filter;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) Object.assign(filters, nested);
  return filters;
}

export function registryRoutes(db: Db) {
  const router = Router();
  const svc = registriesService(db);

  async function load(req: Request) {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!canUseRegistries(req)) throw forbidden();
    return svc.getByRef(companyId, req.params.registryId as string);
  }

  async function log(req: Request, registry: RegistryRow, action: string, details: Record<string, unknown> = {}) {
    const actor = getActorInfo(req);
    await logActivity(db, {
      companyId: registry.companyId,
      actorType: actor.actorType,
      actorId: actor.actorId,
      agentId: actor.agentId,
      runId: actor.runId,
      agentApiKeyId: actor.agentApiKeyId,
      action,
      entityType: "registry",
      entityId: registry.id,
      details: { name: registry.name, slug: registry.slug, ...details },
    });
  }

  router.get("/companies/:companyId/registries", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!canUseRegistries(req)) throw forbidden();
    res.json(await svc.list(companyId, { includeArchived: req.query.includeArchived === "true" }));
  });

  router.post("/companies/:companyId/registries", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!canUseRegistries(req)) throw forbidden();
    const input = body(req);
    const registry = await svc.create(companyId, {
      name: input.name,
      slug: input.slug,
      description: input.description,
      keyLabel: input.keyLabel,
      columns: input.columns,
    }, actorOf(req));
    await log(req, registry, "registry.created", { columns: registry.columns.map((c) => c.key) });
    res.status(201).json(await svc.withStats(registry));
  });

  router.get("/companies/:companyId/registries/:registryId", async (req, res) => {
    res.json(await svc.withStats(await load(req)));
  });

  router.patch("/companies/:companyId/registries/:registryId", async (req, res) => {
    const registry = await load(req);
    const input = body(req);
    const updated = await svc.update(registry, {
      name: input.name,
      description: input.description,
      keyLabel: input.keyLabel,
      columns: input.columns,
      addColumns: input.addColumns,
      status: input.status,
    });
    await log(req, updated, "registry.updated", { changed: Object.keys(input) });
    res.json(await svc.withStats(updated));
  });

  router.delete("/companies/:companyId/registries/:registryId", async (req, res) => {
    const registry = await load(req);
    assertBoard(req);
    await log(req, registry, "registry.deleted");
    await svc.remove(registry);
    res.status(204).end();
  });

  // ---- entries ----

  router.get("/companies/:companyId/registries/:registryId/entries", async (req, res) => {
    const registry = await load(req);
    const query = req.query as Record<string, unknown>;
    res.json(await svc.listEntries(registry, {
      q: query.q,
      status: query.status,
      sort: query.sort,
      dir: query.dir,
      limit: query.limit,
      offset: query.offset,
      filters: parseEntryFilters(query),
    }));
  });

  // Batch upsert: { entries: [{ key, data, mode?, status?, note? }], sourceIssueId?, mode? }
  router.put("/companies/:companyId/registries/:registryId/entries", async (req, res) => {
    const registry = await load(req);
    const input = body(req);
    if (!Array.isArray(input.entries)) throw badRequest("entries must be an array");
    const out = await svc.upsertEntries(registry, input.entries as never, actorOf(req), {
      sourceIssueId: input.sourceIssueId,
      defaultMode: input.mode,
    });
    await log(req, registry, "registry.entries_upserted", {
      created: out.created,
      updated: out.updated,
      unchanged: out.unchanged,
      addedColumns: out.addedColumns,
      keys: out.entries.filter((e) => e.outcome !== "unchanged").map((e) => e.key).slice(0, 50),
      sourceIssueId: input.sourceIssueId ?? null,
    });
    res.json(out);
  });

  router.get("/companies/:companyId/registries/:registryId/entries/:key", async (req, res) => {
    const registry = await load(req);
    const entry = await svc.getEntry(registry, req.params.key);
    res.json({ ...entry, revisions: await svc.listRevisions(entry, Number(req.query.revisions) || 50) });
  });

  // Single-entry upsert: { data, mode?, status?, note?, sourceIssueId? }
  router.patch("/companies/:companyId/registries/:registryId/entries/:key", async (req, res) => {
    const registry = await load(req);
    const input = body(req);
    const out = await svc.upsertEntries(
      registry,
      [{ key: req.params.key, data: input.data, mode: input.mode, status: input.status, note: input.note }],
      actorOf(req),
      { sourceIssueId: input.sourceIssueId },
    );
    const result = out.entries[0]!;
    if (result.outcome !== "unchanged") {
      await log(req, registry, "registry.entries_upserted", {
        created: out.created, updated: out.updated, unchanged: 0, addedColumns: out.addedColumns, keys: [result.key],
        sourceIssueId: input.sourceIssueId ?? null,
      });
    }
    res.json(result);
  });

  router.post("/companies/:companyId/registries/:registryId/entries/:key/archive", async (req, res) => {
    const registry = await load(req);
    await svc.getEntry(registry, req.params.key);
    const input = body(req);
    const out = await svc.upsertEntries(registry, [{ key: req.params.key, status: "archived", note: input.note }], actorOf(req));
    await log(req, registry, "registry.entry_archived", { key: req.params.key, note: input.note ?? null });
    res.json(out.entries[0]);
  });

  router.post("/companies/:companyId/registries/:registryId/entries/:key/restore", async (req, res) => {
    const registry = await load(req);
    await svc.getEntry(registry, req.params.key);
    const out = await svc.upsertEntries(registry, [{ key: req.params.key, status: "active" }], actorOf(req));
    await log(req, registry, "registry.entry_restored", { key: req.params.key });
    res.json(out.entries[0]);
  });

  router.delete("/companies/:companyId/registries/:registryId/entries/:key", async (req, res) => {
    const registry = await load(req);
    assertBoard(req);
    const entry = await svc.getEntry(registry, req.params.key);
    await log(req, registry, "registry.entry_deleted", { key: entry.key });
    await svc.removeEntry(entry);
    res.status(204).end();
  });

  return router;
}
