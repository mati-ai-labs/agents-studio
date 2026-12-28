import { pgTable, uuid, text, integer, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { agents } from "./agents.js";

// Registries: company-scoped, keyed tables that agents create and keep up to date
// (pain points, concepts, partners, ...). Board users read them in the UI; agents read
// and write them through the API. Every entry change is kept as a revision.

/** One column of a registry. `key` is the property name inside an entry's `data`. */
export type RegistryColumn = {
  key: string;
  label: string;
  /** text | longtext | number | url | enum | list | date | boolean */
  type: string;
  description?: string | null;
  /** Allowed values for `enum` columns. */
  options?: string[] | null;
};

export const registries = pgTable(
  "registries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** What an entry's key means, e.g. "Pain point ID" or "Company". */
    keyLabel: text("key_label").notNull().default("Key"),
    columns: jsonb("columns").$type<RegistryColumn[]>().notNull().default([]),
    /** active | archived */
    status: text("status").notNull().default("active"),
    createdByUserId: text("created_by_user_id"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companySlugUq: uniqueIndex("registries_company_slug_uq").on(table.companyId, table.slug),
  }),
);

export const registryEntries = pgTable(
  "registry_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    registryId: uuid("registry_id").notNull().references(() => registries.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    /** active | archived */
    status: text("status").notNull().default("active"),
    revision: integer("revision").notNull().default(1),
    /** Issue and run that last wrote this entry. */
    sourceIssueId: uuid("source_issue_id"),
    sourceRunId: uuid("source_run_id"),
    createdByUserId: text("created_by_user_id"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id"),
    updatedByAgentId: uuid("updated_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    registryKeyUq: uniqueIndex("registry_entries_registry_key_uq").on(table.registryId, table.key),
    registryUpdatedIdx: index("registry_entries_registry_updated_idx").on(table.registryId, table.updatedAt),
  }),
);

export const registryEntryRevisions = pgTable(
  "registry_entry_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryId: uuid("entry_id").notNull().references(() => registryEntries.id, { onDelete: "cascade" }),
    registryId: uuid("registry_id").notNull().references(() => registries.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull(),
    /** Column keys this revision changed (empty for the first revision). */
    changedKeys: jsonb("changed_keys").$type<string[]>().notNull().default([]),
    note: text("note"),
    sourceIssueId: uuid("source_issue_id"),
    sourceRunId: uuid("source_run_id"),
    changedByUserId: text("changed_by_user_id"),
    changedByAgentId: uuid("changed_by_agent_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    entryRevisionUq: uniqueIndex("registry_entry_revisions_entry_revision_uq").on(table.entryId, table.revision),
  }),
);
