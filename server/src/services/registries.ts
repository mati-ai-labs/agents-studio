// Registries: company-scoped, keyed tables that agents create and keep up to date
// (pain points, concepts, partner companies, ...). Writes are upserts by entry key, so
// several agents can add to the same registry without overwriting each other's fields.
// Every change to an entry is kept as a revision with who made it and from which issue/run.
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { issues, registries, registryEntries, registryEntryRevisions, type RegistryColumn } from "@paperclipai/db";
import { badRequest, notFound } from "../errors.js";

export const REGISTRY_COLUMN_TYPES = ["text", "longtext", "number", "url", "enum", "list", "date", "boolean"] as const;
export const REGISTRY_ENTRY_MAX_BYTES = 64 * 1024;
export const REGISTRY_BATCH_MAX = 500;
export const REGISTRY_COLUMNS_MAX = 80;
const COLUMN_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RegistryRow = typeof registries.$inferSelect;
export type RegistryEntryRow = typeof registryEntries.$inferSelect;
export type RegistryActor = { userId: string | null; agentId: string | null; runId: string | null };

export function slugify(value: string) {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "registry";
}

/** "Bet Confidence /100" -> "bet_confidence_100" */
export function columnKeyFromLabel(label: string) {
  let key = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  if (!key) key = "field";
  if (!/^[a-z]/.test(key)) key = `f_${key}`.slice(0, 64);
  return key;
}

function labelFromKey(key: string) {
  const words = key.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function text(value: unknown, field: string, opts: { max?: number; required?: boolean } = {}) {
  if (value === undefined || value === null) {
    if (opts.required) throw badRequest(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw badRequest(`${field} must be a string`);
  const trimmed = value.trim();
  if (opts.required && !trimmed) throw badRequest(`${field} is required`);
  if (opts.max && trimmed.length > opts.max) throw badRequest(`${field} must be at most ${opts.max} characters`);
  return trimmed || null;
}

export function normalizeColumns(value: unknown): RegistryColumn[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw badRequest("columns must be an array");
  if (value.length > REGISTRY_COLUMNS_MAX) throw badRequest(`A registry can have at most ${REGISTRY_COLUMNS_MAX} columns`);
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const col = (typeof raw === "string" ? { label: raw } : raw) as Record<string, unknown>;
    if (!col || typeof col !== "object") throw badRequest(`columns[${index}] must be an object`);
    const label = text(col.label ?? col.key, `columns[${index}].label`, { required: true, max: 120 })!;
    const key = col.key === undefined || col.key === null ? columnKeyFromLabel(label) : String(col.key).trim();
    if (!COLUMN_KEY_RE.test(key)) {
      throw badRequest(`columns[${index}].key must be lower_snake_case (a-z, 0-9, _), starting with a letter`);
    }
    if (seen.has(key)) throw badRequest(`Duplicate column key: ${key}`);
    seen.add(key);
    const type = col.type === undefined || col.type === null ? "text" : String(col.type);
    if (!(REGISTRY_COLUMN_TYPES as readonly string[]).includes(type)) {
      throw badRequest(`columns[${index}].type must be one of ${REGISTRY_COLUMN_TYPES.join(", ")}`);
    }
    const options = Array.isArray(col.options)
      ? [...new Set(col.options.map((o) => String(o).trim()).filter(Boolean))].slice(0, 100)
      : null;
    const description = text(col.description, `columns[${index}].description`, { max: 500 });
    return { key, label, type, ...(description ? { description } : {}), ...(options && options.length ? { options } : {}) };
  });
}

export function assertEntryKey(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") throw badRequest("Entry key is required");
  const key = String(value).trim();
  if (!key) throw badRequest("Entry key is required");
  if (key.length > 200) throw badRequest("Entry key must be at most 200 characters");
  if (/[\r\n\t]/.test(key)) throw badRequest("Entry key cannot contain line breaks or tabs");
  return key;
}

function inferType(value: unknown): string {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "list";
  if (typeof value === "string" && /^https?:\/\/\S+$/i.test(value)) return "url";
  if (typeof value === "string" && value.length > 160) return "longtext";
  return "text";
}

/**
 * Merge (default) applies only the given keys; a null value removes that key.
 * Replace makes `incoming` the whole entry. Returns the new data and the keys that changed.
 */
export function applyEntryData(
  existing: Record<string, unknown> | null,
  incoming: Record<string, unknown>,
  mode: "merge" | "replace",
) {
  const base = mode === "replace" || !existing ? {} : { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null || value === undefined) delete base[key];
    else base[key] = value;
  }
  const before = existing ?? {};
  const keys = new Set([...Object.keys(before), ...Object.keys(base)]);
  const changed = [...keys].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(base[key])).sort();
  return { data: base, changed };
}

function assertDataObject(value: unknown, field: string) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest(`${field} must be an object`);
  for (const key of Object.keys(value)) {
    if (!COLUMN_KEY_RE.test(key)) {
      throw badRequest(`${field}.${key}: field names must be lower_snake_case (a-z, 0-9, _), starting with a letter`);
    }
  }
  return value as Record<string, unknown>;
}

export function summarizeRegistry(row: RegistryRow, stats?: { entryCount: number; lastEntryAt: Date | null }) {
  return {
    id: row.id,
    companyId: row.companyId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    keyLabel: row.keyLabel,
    columns: row.columns ?? [],
    status: row.status,
    createdByUserId: row.createdByUserId,
    createdByAgentId: row.createdByAgentId,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    entryCount: stats?.entryCount ?? null,
    lastEntryAt: stats?.lastEntryAt ?? null,
  };
}

export type EntryInput = { key: unknown; data?: unknown; mode?: unknown; status?: unknown; note?: unknown };

export function registriesService(db: Db) {
  async function getByRef(companyId: string, ref: string) {
    const condition = UUID_RE.test(ref) ? eq(registries.id, ref) : eq(registries.slug, ref.toLowerCase());
    const row = await db
      .select()
      .from(registries)
      .where(and(eq(registries.companyId, companyId), condition))
      .then((rows) => rows[0] ?? null);
    if (!row) throw notFound("Registry not found");
    return row;
  }

  async function stats(registryIds: string[]) {
    if (registryIds.length === 0) return new Map<string, { entryCount: number; lastEntryAt: Date | null }>();
    const rows = await db
      .select({
        registryId: registryEntries.registryId,
        entryCount: sql<number>`count(*) filter (where ${registryEntries.status} = 'active')::int`,
        lastEntryAt: sql<Date | null>`max(${registryEntries.updatedAt})`,
      })
      .from(registryEntries)
      .where(inArray(registryEntries.registryId, registryIds))
      .groupBy(registryEntries.registryId);
    return new Map(rows.map((r) => [r.registryId, { entryCount: Number(r.entryCount), lastEntryAt: r.lastEntryAt ? new Date(r.lastEntryAt) : null }]));
  }

  async function list(companyId: string, opts: { includeArchived?: boolean } = {}) {
    const rows = await db
      .select()
      .from(registries)
      .where(opts.includeArchived ? eq(registries.companyId, companyId) : and(eq(registries.companyId, companyId), eq(registries.status, "active")))
      .orderBy(asc(registries.name));
    const counts = await stats(rows.map((r) => r.id));
    return rows.map((row) => summarizeRegistry(row, counts.get(row.id) ?? { entryCount: 0, lastEntryAt: null }));
  }

  async function withStats(row: RegistryRow) {
    const counts = await stats([row.id]);
    return summarizeRegistry(row, counts.get(row.id) ?? { entryCount: 0, lastEntryAt: null });
  }

  async function uniqueSlug(companyId: string, base: string) {
    const taken = new Set(
      (await db.select({ slug: registries.slug }).from(registries).where(eq(registries.companyId, companyId))).map((r) => r.slug),
    );
    if (!taken.has(base)) return base;
    for (let n = 2; n < 1000; n += 1) {
      const candidate = `${base.slice(0, 44)}-${n}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw badRequest("Could not find a free slug for this registry");
  }

  async function create(
    companyId: string,
    input: { name: unknown; slug?: unknown; description?: unknown; keyLabel?: unknown; columns?: unknown },
    actor: RegistryActor,
  ) {
    const name = text(input.name, "name", { required: true, max: 120 })!;
    const requested = text(input.slug, "slug", { max: 48 });
    const base = slugify(requested ?? name);
    if (requested) {
      const clash = await db
        .select({ id: registries.id })
        .from(registries)
        .where(and(eq(registries.companyId, companyId), eq(registries.slug, base)))
        .then((rows) => rows[0] ?? null);
      if (clash) throw badRequest(`A registry with slug "${base}" already exists`);
    }
    const slug = requested ? base : await uniqueSlug(companyId, base);
    const [row] = await db
      .insert(registries)
      .values({
        companyId,
        slug,
        name,
        description: text(input.description, "description", { max: 4000 }),
        keyLabel: text(input.keyLabel, "keyLabel", { max: 60 }) ?? "Key",
        columns: normalizeColumns(input.columns),
        createdByUserId: actor.userId,
        createdByAgentId: actor.agentId,
      })
      .returning();
    return row!;
  }

  async function update(
    registry: RegistryRow,
    input: { name?: unknown; description?: unknown; keyLabel?: unknown; columns?: unknown; addColumns?: unknown; status?: unknown },
  ) {
    const patch: Partial<typeof registries.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = text(input.name, "name", { required: true, max: 120 })!;
    if (input.description !== undefined) patch.description = text(input.description, "description", { max: 4000 });
    if (input.keyLabel !== undefined) patch.keyLabel = text(input.keyLabel, "keyLabel", { required: true, max: 60 })!;
    if (input.columns !== undefined) patch.columns = normalizeColumns(input.columns);
    if (input.addColumns !== undefined) {
      const current = patch.columns ?? registry.columns ?? [];
      const added = normalizeColumns(input.addColumns).filter((col) => !current.some((c) => c.key === col.key));
      patch.columns = normalizeColumns([...current, ...added]);
    }
    if (input.status !== undefined) {
      if (input.status !== "active" && input.status !== "archived") throw badRequest("status must be active or archived");
      patch.status = input.status;
      patch.archivedAt = input.status === "archived" ? new Date() : null;
    }
    const [row] = await db.update(registries).set(patch).where(eq(registries.id, registry.id)).returning();
    return row!;
  }

  async function remove(registry: RegistryRow) {
    await db.delete(registries).where(eq(registries.id, registry.id));
  }

  async function assertSourceIssue(companyId: string, value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !UUID_RE.test(value)) throw badRequest("sourceIssueId must be an issue id");
    const row = await db
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.id, value), eq(issues.companyId, companyId)))
      .then((rows) => rows[0] ?? null);
    if (!row) throw badRequest("sourceIssueId is not an issue in this company");
    return row.id;
  }

  /** Upsert entries by key. Unknown fields are added to the registry's columns automatically. */
  async function upsertEntries(
    registry: RegistryRow,
    items: EntryInput[],
    actor: RegistryActor,
    opts: { sourceIssueId?: unknown; defaultMode?: unknown } = {},
  ) {
    if (!Array.isArray(items) || items.length === 0) throw badRequest("entries must be a non-empty array");
    if (items.length > REGISTRY_BATCH_MAX) throw badRequest(`At most ${REGISTRY_BATCH_MAX} entries per request`);
    const sourceIssueId = await assertSourceIssue(registry.companyId, opts.sourceIssueId);
    const defaultMode = opts.defaultMode === "replace" ? "replace" : "merge";

    const prepared = items.map((item, index) => {
      if (!item || typeof item !== "object") throw badRequest(`entries[${index}] must be an object`);
      const key = assertEntryKey(item.key);
      const data = assertDataObject(item.data, `entries[${index}].data`);
      const mode = item.mode === undefined ? defaultMode : item.mode;
      if (mode !== "merge" && mode !== "replace") throw badRequest(`entries[${index}].mode must be merge or replace`);
      if (item.status !== undefined && item.status !== "active" && item.status !== "archived") {
        throw badRequest(`entries[${index}].status must be active or archived`);
      }
      const note = text(item.note, `entries[${index}].note`, { max: 1000 });
      return { key, data, mode: mode as "merge" | "replace", status: item.status as "active" | "archived" | undefined, note };
    });
    const keys = prepared.map((p) => p.key);
    if (new Set(keys).size !== keys.length) throw badRequest("Each entry key may appear only once per request");

    return db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(registryEntries)
        .where(and(eq(registryEntries.registryId, registry.id), inArray(registryEntries.key, keys)));
      const existing = new Map(existingRows.map((row) => [row.key, row]));
      const columns = [...(registry.columns ?? [])];
      const now = new Date();
      const result: Array<{ key: string; outcome: "created" | "updated" | "unchanged"; revision: number; status: string; changed: string[] }> = [];

      for (const item of prepared) {
        const prev = existing.get(item.key) ?? null;
        const { data, changed } = applyEntryData(prev?.data ?? null, item.data, item.mode);
        if (Buffer.byteLength(JSON.stringify(data)) > REGISTRY_ENTRY_MAX_BYTES) {
          throw badRequest(`Entry "${item.key}" is larger than ${REGISTRY_ENTRY_MAX_BYTES / 1024} KB`);
        }
        for (const field of Object.keys(data)) {
          if (!columns.some((c) => c.key === field)) columns.push({ key: field, label: labelFromKey(field), type: inferType(data[field]) });
        }
        const status = item.status ?? prev?.status ?? "active";
        const statusChanged = !!prev && status !== prev.status;
        if (prev && changed.length === 0 && !statusChanged) {
          result.push({ key: item.key, outcome: "unchanged", revision: prev.revision, status: prev.status, changed: [] });
          continue;
        }
        const revision = prev ? prev.revision + 1 : 1;
        let entryId: string;
        if (prev) {
          await tx
            .update(registryEntries)
            .set({
              data,
              status,
              revision,
              archivedAt: status === "archived" ? (prev.archivedAt ?? now) : null,
              sourceIssueId: sourceIssueId ?? prev.sourceIssueId,
              sourceRunId: actor.runId ?? prev.sourceRunId,
              updatedByUserId: actor.userId,
              updatedByAgentId: actor.agentId,
              updatedAt: now,
            })
            .where(eq(registryEntries.id, prev.id));
          entryId = prev.id;
        } else {
          const [row] = await tx
            .insert(registryEntries)
            .values({
              registryId: registry.id,
              companyId: registry.companyId,
              key: item.key,
              data,
              status,
              revision,
              archivedAt: status === "archived" ? now : null,
              sourceIssueId,
              sourceRunId: actor.runId,
              createdByUserId: actor.userId,
              createdByAgentId: actor.agentId,
              updatedByUserId: actor.userId,
              updatedByAgentId: actor.agentId,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: registryEntries.id });
          entryId = row!.id;
        }
        await tx.insert(registryEntryRevisions).values({
          entryId,
          registryId: registry.id,
          revision,
          data,
          status,
          changedKeys: prev ? (statusChanged ? [...changed, "status"] : changed) : [],
          note: item.note,
          sourceIssueId,
          sourceRunId: actor.runId,
          changedByUserId: actor.userId,
          changedByAgentId: actor.agentId,
          createdAt: now,
        });
        result.push({ key: item.key, outcome: prev ? "updated" : "created", revision, status, changed });
      }

      const columnsChanged = columns.length !== (registry.columns ?? []).length;
      await tx
        .update(registries)
        .set({ ...(columnsChanged ? { columns } : {}), updatedAt: now })
        .where(eq(registries.id, registry.id));

      return {
        created: result.filter((r) => r.outcome === "created").length,
        updated: result.filter((r) => r.outcome === "updated").length,
        unchanged: result.filter((r) => r.outcome === "unchanged").length,
        addedColumns: columns.slice((registry.columns ?? []).length).map((c) => c.key),
        entries: result,
      };
    });
  }

  async function listEntries(
    registry: RegistryRow,
    query: { q?: unknown; status?: unknown; sort?: unknown; dir?: unknown; limit?: unknown; offset?: unknown; filters?: Record<string, unknown> },
  ) {
    const conditions: SQL[] = [eq(registryEntries.registryId, registry.id)];
    const status = typeof query.status === "string" ? query.status : "active";
    if (status !== "all") {
      if (status !== "active" && status !== "archived") throw badRequest("status must be active, archived or all");
      conditions.push(eq(registryEntries.status, status));
    }
    const q = typeof query.q === "string" ? query.q.trim() : "";
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conditions.push(sql`(${registryEntries.key} ilike ${like} or ${registryEntries.data}::text ilike ${like})`);
    }
    for (const [field, value] of Object.entries(query.filters ?? {})) {
      if (!COLUMN_KEY_RE.test(field)) throw badRequest(`Unknown filter field: ${field}`);
      const values = (Array.isArray(value) ? value : [value]).map((v) => String(v));
      // Matches a plain value, or a list column that contains the value.
      conditions.push(
        sql`(${registryEntries.data}->>${field} in (${sql.join(values.map((v) => sql`${v}`), sql`, `)}) or (jsonb_typeof(${registryEntries.data}->${field}) = 'array' and ${registryEntries.data}->${field} ?| array[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]))`,
      );
    }

    const dir = query.dir === "asc" ? "asc" : query.dir === "desc" ? "desc" : null;
    const sortField = typeof query.sort === "string" ? query.sort : "updatedAt";
    let order: SQL;
    if (sortField === "key") order = dir === "desc" ? desc(registryEntries.key) : asc(registryEntries.key);
    else if (sortField === "createdAt") order = dir === "asc" ? asc(registryEntries.createdAt) : desc(registryEntries.createdAt);
    else if (sortField === "updatedAt") order = dir === "asc" ? asc(registryEntries.updatedAt) : desc(registryEntries.updatedAt);
    else {
      if (!COLUMN_KEY_RE.test(sortField)) throw badRequest(`Unknown sort field: ${sortField}`);
      const column = (registry.columns ?? []).find((c) => c.key === sortField);
      const value = column?.type === "number"
        ? sql`case when (${registryEntries.data}->>${sortField}) ~ '^-?[0-9]+(\\.[0-9]+)?$' then (${registryEntries.data}->>${sortField})::numeric end`
        : sql`lower(${registryEntries.data}->>${sortField})`;
      order = dir === "asc" ? sql`${value} asc nulls last` : sql`${value} desc nulls last`;
    }

    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 1000);
    const offset = Math.max(Number(query.offset) || 0, 0);
    const where = and(...conditions);
    const [rows, totals] = await Promise.all([
      db.select().from(registryEntries).where(where).orderBy(order, asc(registryEntries.key)).limit(limit).offset(offset),
      db.select({ total: sql<number>`count(*)::int` }).from(registryEntries).where(where),
    ]);
    return { total: Number(totals[0]?.total ?? 0), limit, offset, entries: rows };
  }

  async function getEntry(registry: RegistryRow, keyRef: unknown) {
    const key = assertEntryKey(keyRef);
    const entry = await db
      .select()
      .from(registryEntries)
      .where(and(eq(registryEntries.registryId, registry.id), eq(registryEntries.key, key)))
      .then((rows) => rows[0] ?? null);
    if (!entry) throw notFound("Entry not found");
    return entry;
  }

  async function listRevisions(entry: RegistryEntryRow, limit = 50) {
    return db
      .select()
      .from(registryEntryRevisions)
      .where(eq(registryEntryRevisions.entryId, entry.id))
      .orderBy(desc(registryEntryRevisions.revision))
      .limit(Math.min(Math.max(limit, 1), 200));
  }

  async function removeEntry(entry: RegistryEntryRow) {
    await db.delete(registryEntries).where(eq(registryEntries.id, entry.id));
  }

  return { getByRef, list, withStats, create, update, remove, upsertEntries, listEntries, getEntry, listRevisions, removeEntry };
}
