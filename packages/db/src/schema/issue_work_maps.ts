import { pgTable, uuid, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { issues } from "./issues.js";
import { agents } from "./agents.js";

/**
 * Agent-built "work map" for an issue: lanes, nodes and edges describing how the work
 * happened. Drawn by the Work Updates agent map and timeline. One row per issue.
 */
export const issueWorkMaps = pgTable(
  "issue_work_maps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id").notNull().references(() => issues.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("building"),
    map: jsonb("map").$type<Record<string, unknown>>(),
    error: text("error"),
    buildIssueId: uuid("build_issue_id").references(() => issues.id, { onDelete: "set null" }),
    builderAgentId: uuid("builder_agent_id").references(() => agents.id, { onDelete: "set null" }),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    issueUq: uniqueIndex("issue_work_maps_issue_uq").on(table.issueId),
    companyIdx: index("issue_work_maps_company_idx").on(table.companyId),
    buildIssueIdx: index("issue_work_maps_build_issue_idx").on(table.buildIssueId),
  }),
);
