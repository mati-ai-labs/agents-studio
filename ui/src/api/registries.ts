import { api } from "./client";

export type RegistryColumn = {
  key: string;
  label: string;
  type: "text" | "longtext" | "number" | "url" | "enum" | "list" | "date" | "boolean" | string;
  description?: string | null;
  options?: string[] | null;
};

export type Registry = {
  id: string;
  companyId: string;
  slug: string;
  name: string;
  description: string | null;
  keyLabel: string;
  columns: RegistryColumn[];
  status: "active" | "archived" | string;
  createdByUserId: string | null;
  createdByAgentId: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  entryCount: number | null;
  lastEntryAt: string | null;
};

export type RegistryEntry = {
  id: string;
  registryId: string;
  key: string;
  data: Record<string, unknown>;
  status: "active" | "archived" | string;
  revision: number;
  sourceIssueId: string | null;
  sourceRunId: string | null;
  createdByUserId: string | null;
  createdByAgentId: string | null;
  updatedByUserId: string | null;
  updatedByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RegistryEntryRevision = {
  id: string;
  revision: number;
  data: Record<string, unknown>;
  status: string;
  changedKeys: string[];
  note: string | null;
  sourceIssueId: string | null;
  sourceRunId: string | null;
  changedByUserId: string | null;
  changedByAgentId: string | null;
  createdAt: string;
};

export type RegistryEntryQuery = {
  q?: string;
  status?: "active" | "archived" | "all";
  sort?: string;
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
  filters?: Record<string, string>;
};

const base = (companyId: string, registryId: string) => `/companies/${companyId}/registries/${encodeURIComponent(registryId)}`;

function entryParams(query: RegistryEntryQuery) {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.sort) params.set("sort", query.sort);
  if (query.dir) params.set("dir", query.dir);
  if (query.limit) params.set("limit", String(query.limit));
  if (query.offset) params.set("offset", String(query.offset));
  for (const [field, value] of Object.entries(query.filters ?? {})) if (value) params.set(`filter.${field}`, value);
  const q = params.toString();
  return q ? `?${q}` : "";
}

export const registriesApi = {
  list: (companyId: string, opts: { includeArchived?: boolean } = {}) =>
    api.get<Registry[]>(`/companies/${companyId}/registries${opts.includeArchived ? "?includeArchived=true" : ""}`),
  get: (companyId: string, id: string) => api.get<Registry>(base(companyId, id)),
  create: (companyId: string, data: { name: string; description?: string; keyLabel?: string; columns?: Array<Partial<RegistryColumn> | string> }) =>
    api.post<Registry>(`/companies/${companyId}/registries`, data),
  update: (companyId: string, id: string, data: Partial<Pick<Registry, "name" | "description" | "keyLabel" | "columns" | "status">>) =>
    api.patch<Registry>(base(companyId, id), data),
  remove: (companyId: string, id: string) => api.delete<void>(base(companyId, id)),
  entries: (companyId: string, id: string, query: RegistryEntryQuery = {}) =>
    api.get<{ total: number; limit: number; offset: number; entries: RegistryEntry[] }>(`${base(companyId, id)}/entries${entryParams(query)}`),
  entry: (companyId: string, id: string, key: string) =>
    api.get<RegistryEntry & { revisions: RegistryEntryRevision[] }>(`${base(companyId, id)}/entries/${encodeURIComponent(key)}`),
  archiveEntry: (companyId: string, id: string, key: string) =>
    api.post<unknown>(`${base(companyId, id)}/entries/${encodeURIComponent(key)}/archive`, {}),
  restoreEntry: (companyId: string, id: string, key: string) =>
    api.post<unknown>(`${base(companyId, id)}/entries/${encodeURIComponent(key)}/restore`, {}),
};

export const registryKeys = {
  list: (companyId: string) => ["registries", companyId] as const,
  detail: (companyId: string, id: string) => ["registries", companyId, id] as const,
  entries: (companyId: string, id: string, query: RegistryEntryQuery) => ["registries", companyId, id, "entries", query] as const,
  entry: (companyId: string, id: string, key: string) => ["registries", companyId, id, "entry", key] as const,
};
