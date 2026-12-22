import type { IssueWorkMapRecord, WorkMap } from "@paperclipai/shared";
import { api } from "./client";

export const workMapsApi = {
  get: (issueId: string) => api.get<IssueWorkMapRecord | null>(`/issues/${issueId}/work-map`),
  build: (issueId: string, data: { agentId?: string; note?: string } = {}) =>
    api.post<IssueWorkMapRecord>(`/issues/${issueId}/work-map/build`, data),
  save: (issueId: string, map: WorkMap) => api.put<IssueWorkMapRecord>(`/issues/${issueId}/work-map`, { map }),
};
