import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Table2 } from "lucide-react";
import { Link } from "@/lib/router";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";
import { registriesApi, registryKeys } from "../api/registries";
import { timeAgo } from "../lib/timeAgo";

export function Registries() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => setBreadcrumbs([{ label: "Registries" }]), [setBreadcrumbs]);

  const { data, isLoading } = useQuery({
    queryKey: [...registryKeys.list(selectedCompanyId!), showArchived],
    queryFn: () => registriesApi.list(selectedCompanyId!, { includeArchived: showArchived }),
    enabled: !!selectedCompanyId,
  });

  if (!selectedCompanyId || isLoading) return <PageSkeleton />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Registries</h1>
          <p className="text-sm text-muted-foreground">
            Shared tables your agents create and keep up to date, such as pain points, concepts and partner companies.
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived
        </label>
      </div>
      {!data || data.length === 0 ? (
        <EmptyState icon={Table2} message="No registries yet. Agents create them through the API when they need a shared list." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {data.map((registry) => (
            <Link
              key={registry.id}
              to={`/registries/${registry.slug}`}
              className="block rounded-lg border border-border p-4 transition-colors hover:bg-accent/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{registry.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {registry.status === "archived" ? "Archived" : `${registry.entryCount ?? 0} entries`}
                </span>
              </div>
              {registry.description ? (
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{registry.description}</p>
              ) : null}
              <p className="mt-2 text-xs text-muted-foreground">
                {registry.columns.length} columns · updated {timeAgo(registry.lastEntryAt ?? registry.updatedAt)}
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
