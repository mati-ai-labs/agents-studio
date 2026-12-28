import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { agents, companies, createDb, issues, registries, registryEntries, registryEntryRevisions } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import {
  applyEntryData,
  assertEntryKey,
  columnKeyFromLabel,
  normalizeColumns,
  registriesService,
  slugify,
} from "../services/registries.js";
import { canUseRegistries, parseEntryFilters } from "../routes/registries.js";

describe("registry helpers", () => {
  it("derives slugs and column keys", () => {
    expect(slugify("Partner Registry — YC Slipstream!")).toBe("partner-registry-yc-slipstream");
    expect(columnKeyFromLabel("Best Bet Confidence /100")).toBe("best_bet_confidence_100");
    expect(columnKeyFromLabel("2nd source")).toBe("f_2nd_source");
  });

  it("validates columns", () => {
    expect(normalizeColumns(["Market", { label: "Demand /25", type: "number" }])).toEqual([
      { key: "market", label: "Market", type: "text" },
      { key: "demand_25", label: "Demand /25", type: "number" },
    ]);
    expect(() => normalizeColumns([{ label: "A", key: "a" }, { label: "B", key: "a" }])).toThrow(/Duplicate/);
    expect(() => normalizeColumns([{ label: "A", type: "money" }])).toThrow(/type/);
    expect(() => normalizeColumns([{ label: "A", key: "Bad Key" }])).toThrow(/snake/);
  });

  it("validates entry keys", () => {
    expect(assertEntryKey("  RD-09 ")).toBe("RD-09");
    expect(assertEntryKey(42)).toBe("42");
    expect(() => assertEntryKey("")).toThrow();
    expect(() => assertEntryKey("a\nb")).toThrow();
  });

  it("merges by default, removes null fields, and reports changed keys", () => {
    const merged = applyEntryData({ a: 1, b: "x" }, { b: "y", c: [1], a: null }, "merge");
    expect(merged.data).toEqual({ b: "y", c: [1] });
    expect(merged.changed).toEqual(["a", "b", "c"]);
    expect(applyEntryData({ a: 1, b: 2 }, { a: 1 }, "replace").data).toEqual({ a: 1 });
    expect(applyEntryData({ a: 1 }, { a: 1 }, "merge").changed).toEqual([]);
  });

  it("parses filter query params", () => {
    expect(parseEntryFilters({ "filter.status": ["Probe", "Commit"], q: "x" })).toEqual({ status: ["Probe", "Commit"] });
    expect(parseEntryFilters({ filter: { market: "tax" } })).toEqual({ market: "tax" });
  });

  it("lets board members and agents use registries, nobody else", () => {
    expect(canUseRegistries({ actor: { type: "board" } } as unknown as Request)).toBe(true);
    expect(canUseRegistries({ actor: { type: "agent" } } as unknown as Request)).toBe(true);
    expect(canUseRegistries({ actor: { type: "none" } } as unknown as Request)).toBe(false);
  });
});

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

describeEmbeddedPostgres("registriesService", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-registries-");
    db = createDb(tempDb.connectionString);
  }, 120_000);

  afterEach(async () => {
    await db.delete(registryEntryRevisions);
    await db.delete(registryEntries);
    await db.delete(registries);
    await db.delete(issues);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seed() {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Mati", issuePrefix: `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}` });
    const agentId = randomUUID();
    await db.insert(agents).values({ id: agentId, companyId, name: "Concept Mapper", role: "general", adapterType: "claude_local", adapterConfig: {} });
    const issueId = randomUUID();
    await db.insert(issues).values({ id: issueId, companyId, title: "Weekly map", status: "in_progress", priority: "medium", identifier: "T-1", issueNumber: 1 });
    return { companyId, agentId, issueId, actor: { userId: null, agentId, runId: null } };
  }

  it("creates registries with unique slugs and looks them up by slug or id", async () => {
    const { companyId, actor } = await seed();
    const svc = registriesService(db);
    const a = await svc.create(companyId, { name: "Pain Points", keyLabel: "Pain point ID", columns: ["Theme", { label: "Threads", type: "number" }] }, actor);
    const b = await svc.create(companyId, { name: "Pain points" }, actor);
    expect(a.slug).toBe("pain-points");
    expect(b.slug).toBe("pain-points-2");
    expect((await svc.getByRef(companyId, "pain-points")).id).toBe(a.id);
    expect((await svc.getByRef(companyId, a.id)).name).toBe("Pain Points");
    await expect(svc.create(companyId, { name: "X", slug: "pain-points" }, actor)).rejects.toThrow(/already exists/);
    await expect(svc.getByRef(randomUUID(), "pain-points")).rejects.toThrow(/not found/);
  });

  it("upserts by key, merges fields from different writers, keeps revisions and adds columns", async () => {
    const { companyId, actor, issueId } = await seed();
    const svc = registriesService(db);
    const reg = await svc.create(companyId, { name: "Partners", columns: ["Archetype"] }, actor);

    const first = await svc.upsertEntries(reg, [
      { key: "Xero", data: { archetype: "Accounting SaaS", signal: 1 } },
      { key: "Pax8", data: { archetype: "Distributor" } },
    ], actor, { sourceIssueId: issueId });
    expect(first).toMatchObject({ created: 2, updated: 0, unchanged: 0, addedColumns: ["signal"] });

    // A second writer adds its own field without touching the first writer's.
    const second = await svc.upsertEntries(reg, [{ key: "Xero", data: { recommendation: "Probe" } }], { userId: "u1", agentId: null, runId: null });
    expect(second.entries[0]).toMatchObject({ outcome: "updated", revision: 2, changed: ["recommendation"] });
    const repeat = await svc.upsertEntries(reg, [{ key: "Xero", data: { recommendation: "Probe" } }], actor);
    expect(repeat.unchanged).toBe(1);

    const fresh = await svc.getByRef(companyId, reg.id);
    expect(fresh.columns.map((c) => c.key)).toEqual(["archetype", "signal", "recommendation"]);
    const entry = await svc.getEntry(fresh, "Xero");
    expect(entry.data).toEqual({ archetype: "Accounting SaaS", signal: 1, recommendation: "Probe" });
    expect(entry.sourceIssueId).toBe(issueId);
    const revisions = await svc.listRevisions(entry);
    expect(revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect(revisions[0]!.changedByUserId).toBe("u1");

    await expect(svc.upsertEntries(fresh, [{ key: "A" }, { key: "A" }], actor)).rejects.toThrow(/only once/);
    await expect(svc.upsertEntries(fresh, [{ key: "A", data: { "Bad Field": 1 } }], actor)).rejects.toThrow(/snake/);
    await expect(svc.upsertEntries(fresh, [{ key: "A" }], actor, { sourceIssueId: randomUUID() })).rejects.toThrow(/not an issue/);
  });

  it("archives and restores entries, and lists with search, filters and sort", async () => {
    const { companyId, actor } = await seed();
    const svc = registriesService(db);
    const reg = await svc.create(companyId, {
      name: "Concepts",
      columns: [{ label: "Status", type: "enum", options: ["market-signal", "validated"] }, { label: "Demand", type: "number" }, { label: "Tags", type: "list" }],
    }, actor);
    await svc.upsertEntries(reg, [
      { key: "CN-1", data: { status: "market-signal", demand: 20, tags: ["tax"], title: "Tax importer" } },
      { key: "CN-2", data: { status: "validated", demand: 9, tags: ["msp"] } },
      { key: "CN-3", data: { status: "market-signal", demand: 17, tags: ["tax", "smb"] } },
    ], actor);
    const r = await svc.getByRef(companyId, reg.id);

    const byDemand = await svc.listEntries(r, { sort: "demand", dir: "desc" });
    expect(byDemand.entries.map((e) => e.key)).toEqual(["CN-1", "CN-3", "CN-2"]);
    expect(byDemand.total).toBe(3);
    expect((await svc.listEntries(r, { q: "importer" })).entries.map((e) => e.key)).toEqual(["CN-1"]);
    expect((await svc.listEntries(r, { filters: { status: "market-signal" }, sort: "key", dir: "asc" })).entries.map((e) => e.key)).toEqual(["CN-1", "CN-3"]);
    expect((await svc.listEntries(r, { filters: { tags: "tax" }, sort: "key", dir: "asc" })).entries.map((e) => e.key)).toEqual(["CN-1", "CN-3"]);

    const archived = await svc.upsertEntries(r, [{ key: "CN-2", status: "archived", note: "merged into CN-1" }], actor);
    expect(archived.entries[0]).toMatchObject({ outcome: "updated", status: "archived" });
    expect((await svc.listEntries(r, {})).total).toBe(2);
    expect((await svc.listEntries(r, { status: "archived" })).entries.map((e) => e.key)).toEqual(["CN-2"]);
    expect((await svc.list(companyId))[0]!.entryCount).toBe(2);
    await svc.upsertEntries(r, [{ key: "CN-2", status: "active" }], actor);
    expect((await svc.listEntries(r, {})).total).toBe(3);
    await expect(svc.listEntries(r, { sort: "drop table" })).rejects.toThrow(/sort/);
  });

  it("adds columns and archives registries", async () => {
    const { companyId, actor } = await seed();
    const svc = registriesService(db);
    const reg = await svc.create(companyId, { name: "Pain points", columns: ["Theme"] }, actor);
    const updated = await svc.update(reg, { addColumns: ["Theme", { label: "Market" }], description: "Shared list" });
    expect(updated.columns.map((c) => c.key)).toEqual(["theme", "market"]);
    const archived = await svc.update(updated, { status: "archived" });
    expect(archived.archivedAt).not.toBeNull();
    expect(await svc.list(companyId)).toHaveLength(0);
    expect(await svc.list(companyId, { includeArchived: true })).toHaveLength(1);
  });
});
