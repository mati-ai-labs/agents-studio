/**
 * @fileoverview API client for hosted MCP servers (tool connections with mcp_remote transport).
 * @see server/src/routes/tool-access.ts
 */
import type { ConnectToolAppResult, ToolCatalogEntry, ToolConnection } from "@paperclipai/shared";
import { api } from "./client";

export interface ConnectMcpServerInput {
  link?: string;
  galleryKey?: string;
  name?: string;
  oauthClientId?: string;
}

export interface McpGalleryApp {
  slug: string;
  name: string;
}

export const mcpServersApi = {
  listConnections: async (companyId: string) =>
    (await api.get<{ connections: ToolConnection[] }>(`/companies/${companyId}/tools/connections`)).connections,
  listGallery: async (companyId: string) =>
    (await api.get<{ apps: McpGalleryApp[] }>(`/companies/${companyId}/tools/gallery`)).apps,
  connect: (companyId: string, input: ConnectMcpServerInput) =>
    api.post<ConnectToolAppResult>(`/companies/${companyId}/tools/apps/connect`, input),
  listCatalog: async (connectionId: string) =>
    (await api.get<{ catalog: ToolCatalogEntry[] }>(`/tool-connections/${connectionId}/catalog`)).catalog,
};

/** Tools found after connecting that an operator has not yet reviewed (quarantined). */
export function countAwaitingReview(catalog: ToolCatalogEntry[]): number {
  return catalog.filter((entry) => entry.status === "quarantined").length;
}
