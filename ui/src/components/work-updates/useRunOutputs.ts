import { useQueries } from "@tanstack/react-query";
import type { Issue } from "@paperclipai/shared";
import { issuesApi } from "../../api/issues";
import { queryKeys } from "../../lib/queryKeys";

export interface RunOutput {
  key: string;
  kind: "document" | "link";
  title: string;
  href: string | null;
  issueId: string;
  createdAt: Date | string | null;
}

/**
 * What each run produced: its attachments and work products (the same data as
 * the issue's Output tab). Loaded only while a view that shows them is open.
 */
export function useRunOutputs(issues: Issue[], enabled: boolean) {
  const attachmentQueries = useQueries({
    queries: issues.map((issue) => ({
      queryKey: queryKeys.issues.attachments(issue.id),
      queryFn: () => issuesApi.listAttachments(issue.id),
      enabled,
      staleTime: 30_000,
    })),
  });
  const workProductQueries = useQueries({
    queries: issues.map((issue) => ({
      queryKey: queryKeys.issues.workProducts(issue.id),
      queryFn: () => issuesApi.listWorkProducts(issue.id),
      enabled,
      staleTime: 30_000,
    })),
  });

  const byIssueId = new Map<string, RunOutput[]>();
  issues.forEach((issue, index) => {
    const attachments = attachmentQueries[index]?.data ?? [];
    const workProducts = workProductQueries[index]?.data ?? [];
    byIssueId.set(issue.id, [
      ...attachments.map((attachment) => ({
        key: `attachment:${attachment.id}`,
        kind: "document" as const,
        title: attachment.originalFilename ?? "Attachment",
        href: attachment.contentPath,
        issueId: issue.id,
        createdAt: attachment.createdAt,
      })),
      ...workProducts.map((product) => ({
        key: `work-product:${product.id}`,
        kind: product.url ? ("link" as const) : ("document" as const),
        title: product.title,
        href: product.url,
        issueId: issue.id,
        createdAt: product.createdAt,
      })),
    ]);
  });

  const loading = enabled
    && (attachmentQueries.some((query) => query.isLoading) || workProductQueries.some((query) => query.isLoading));
  return { byIssueId, loading };
}
