import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Columns3, Download, ExternalLink, Search } from "lucide-react";
import { Link, useParams } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { useToastActions } from "../context/ToastContext";
import { PageSkeleton } from "../components/PageSkeleton";
import { agentsApi } from "../api/agents";
import {
  registriesApi,
  registryKeys,
  type Registry,
  type RegistryColumn,
  type RegistryEntry,
  type RegistryEntryQuery,
} from "../api/registries";
import { timeAgo } from "../lib/timeAgo";

const PAGE_SIZE = 100;
const DEFAULT_VISIBLE = 8;

export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((v) => formatCell(v)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function toCsv(columns: Array<{ key: string; label: string }>, keyLabel: string, entries: RegistryEntry[]) {
  const escape = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const header = [keyLabel, ...columns.map((c) => c.label), "Updated"].map(escape).join(",");
  const rows = entries.map((e) =>
    [e.key, ...columns.map((c) => formatCell(e.data[c.key])), e.updatedAt].map((v) => escape(String(v))).join(","),
  );
  return [header, ...rows].join("\n");
}

function Cell({ column, value }: { column: RegistryColumn; value: unknown }) {
  if (value === null || value === undefined || value === "") return <span className="text-muted-foreground/50">—</span>;
  if (column.type === "url" && typeof value === "string" && /^https?:\/\//i.test(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer" className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
        {value.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
      </a>
    );
  }
  if (Array.isArray(value)) {
    return (
      <span className="flex flex-wrap gap-1">
        {value.slice(0, 6).map((v, i) => (
          <span key={i} className="rounded bg-muted px-1.5 py-0.5 text-xs">{formatCell(v)}</span>
        ))}
        {value.length > 6 ? <span className="text-xs text-muted-foreground">+{value.length - 6}</span> : null}
      </span>
    );
  }
  if (column.type === "enum") return <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{formatCell(value)}</span>;
  return <span className="line-clamp-2">{formatCell(value)}</span>;
}

function useAgentNames(companyId: string | null | undefined) {
  const { data } = useQuery({
    queryKey: ["agents", companyId],
    queryFn: () => agentsApi.list(companyId!),
    enabled: !!companyId,
  });
  return useMemo(() => new Map((data ?? []).map((a) => [a.id, a.name])), [data]);
}

function EntrySheet({
  companyId,
  registry,
  entryKey,
  onClose,
}: {
  companyId: string;
  registry: Registry;
  entryKey: string | null;
  onClose: () => void;
}) {
  const agentNames = useAgentNames(companyId);
  const queryClient = useQueryClient();
  const { pushToast } = useToastActions();
  const { data: entry } = useQuery({
    queryKey: registryKeys.entry(companyId, registry.id, entryKey ?? ""),
    queryFn: () => registriesApi.entry(companyId, registry.id, entryKey!),
    enabled: !!entryKey,
  });
  const toggle = useMutation({
    mutationFn: () =>
      entry?.status === "archived"
        ? registriesApi.restoreEntry(companyId, registry.id, entry.key)
        : registriesApi.archiveEntry(companyId, registry.id, entry!.key),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: registryKeys.detail(companyId, registry.id) });
      queryClient.invalidateQueries({ queryKey: registryKeys.list(companyId) });
    },
    onError: (err) => pushToast({ title: "Could not update the entry", body: err instanceof Error ? err.message : String(err), tone: "error" }),
  });
  const who = (agentId: string | null, userId: string | null) =>
    agentId ? agentNames.get(agentId) ?? "Agent" : userId ? "Board user" : "—";
  const fields = useMemo(() => {
    if (!entry) return [];
    const known = registry.columns.filter((c) => entry.data[c.key] !== undefined);
    const extra = Object.keys(entry.data)
      .filter((k) => !registry.columns.some((c) => c.key === k))
      .map((k) => ({ key: k, label: k, type: "text" }) as RegistryColumn);
    return [...known, ...extra];
  }, [entry, registry.columns]);

  return (
    <Sheet open={!!entryKey} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="break-words">{entryKey}</SheetTitle>
          <SheetDescription>
            {registry.keyLabel} in {registry.name}
            {entry ? ` · revision ${entry.revision}${entry.status === "archived" ? " · archived" : ""}` : ""}
          </SheetDescription>
        </SheetHeader>
        {!entry ? (
          <p className="p-4 text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-6 p-4">
            <dl className="space-y-3">
              {fields.map((column) => (
                <div key={column.key}>
                  <dt className="text-xs font-medium text-muted-foreground">{column.label}</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm">
                    {column.type === "url" ? <Cell column={column} value={entry.data[column.key]} /> : formatCell(entry.data[column.key])}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="space-y-1 border-t border-border pt-4 text-xs text-muted-foreground">
              <p>Created {new Date(entry.createdAt).toLocaleString()} by {who(entry.createdByAgentId, entry.createdByUserId)}</p>
              <p>Last updated {new Date(entry.updatedAt).toLocaleString()} by {who(entry.updatedByAgentId, entry.updatedByUserId)}</p>
              {entry.sourceIssueId ? (
                <p>
                  Source:{" "}
                  <Link to={`/issues/${entry.sourceIssueId}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                    issue <ExternalLink className="h-3 w-3" />
                  </Link>
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">History</h3>
              <ol className="space-y-2">
                {entry.revisions.map((rev) => (
                  <li key={rev.id} className="rounded border border-border p-2 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium">Revision {rev.revision}</span>
                      <span className="text-muted-foreground">{timeAgo(rev.createdAt)}</span>
                    </div>
                    <p className="mt-0.5 text-muted-foreground">
                      {who(rev.changedByAgentId, rev.changedByUserId)}
                      {rev.revision === 1 ? " created it" : rev.changedKeys.length ? ` changed ${rev.changedKeys.join(", ")}` : " saved it"}
                      {rev.sourceIssueId ? (
                        <>
                          {" "}from <Link to={`/issues/${rev.sourceIssueId}`} className="text-primary hover:underline">an issue</Link>
                        </>
                      ) : null}
                    </p>
                    {rev.note ? <p className="mt-1">{rev.note}</p> : null}
                  </li>
                ))}
              </ol>
            </div>
            <Button variant="outline" size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate()}>
              {entry.status === "archived" ? "Restore entry" : "Archive entry"}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function RegistryView() {
  const { registryId } = useParams<{ registryId: string }>();
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"active" | "archived" | "all">("active");
  const [sort, setSort] = useState<{ field: string; dir: "asc" | "desc" }>({ field: "updatedAt", dir: "desc" });
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const [hidden, setHidden] = useState<Set<string> | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data: registry, isLoading } = useQuery({
    queryKey: registryKeys.detail(selectedCompanyId!, registryId!),
    queryFn: () => registriesApi.get(selectedCompanyId!, registryId!),
    enabled: !!selectedCompanyId && !!registryId,
  });

  useEffect(() => {
    setBreadcrumbs([{ label: "Registries", href: "/registries" }, { label: registry?.name ?? "…" }]);
  }, [setBreadcrumbs, registry?.name]);

  const query: RegistryEntryQuery = {
    q: q || undefined,
    status,
    sort: sort.field,
    dir: sort.dir,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
    filters,
  };
  const { data: result, isFetching } = useQuery({
    queryKey: registryKeys.entries(selectedCompanyId!, registryId!, query),
    queryFn: () => registriesApi.entries(selectedCompanyId!, registry!.id, query),
    enabled: !!registry,
    placeholderData: (prev) => prev,
  });

  const hiddenKeys = useMemo(
    () => hidden ?? new Set((registry?.columns ?? []).slice(DEFAULT_VISIBLE).map((c) => c.key)),
    [hidden, registry?.columns],
  );
  const visible = (registry?.columns ?? []).filter((c) => !hiddenKeys.has(c.key));
  const enumColumns = (registry?.columns ?? []).filter((c) => c.type === "enum" && (c.options?.length ?? 0) > 0);

  if (!selectedCompanyId || isLoading || !registry) return <PageSkeleton />;

  const total = result?.total ?? 0;
  const toggleSort = (field: string) =>
    setSort((s) => (s.field === field ? { field, dir: s.dir === "asc" ? "desc" : "asc" } : { field, dir: "asc" }));
  const SortIcon = ({ field }: { field: string }) =>
    sort.field === field ? (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : null;

  async function downloadCsv() {
    const all = await registriesApi.entries(selectedCompanyId!, registry!.id, { ...query, limit: 1000, offset: 0 });
    const blob = new Blob([toCsv(registry!.columns, registry!.keyLabel, all.entries)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${registry!.slug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">{registry.name}</h1>
        {registry.description ? <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{registry.description}</p> : null}
        <p className="mt-1 text-xs text-muted-foreground">
          {registry.entryCount ?? 0} active entries · {registry.columns.length} columns · updated {timeAgo(registry.lastEntryAt ?? registry.updatedAt)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search entries" className="pl-8" />
        </div>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status);
            setPage(0);
          }}
        >
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>
        {enumColumns.map((column) => (
          <select
            key={column.key}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={filters[column.key] ?? ""}
            onChange={(e) => {
              setFilters((f) => ({ ...f, [column.key]: e.target.value }));
              setPage(0);
            }}
          >
            <option value="">{column.label}: any</option>
            {column.options!.map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm"><Columns3 className="mr-1 h-4 w-4" /> Columns</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
              <DropdownMenuLabel>Show columns</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {registry.columns.map((column) => (
                <DropdownMenuCheckboxItem
                  key={column.key}
                  checked={!hiddenKeys.has(column.key)}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(checked) => {
                    const next = new Set(hiddenKeys);
                    if (checked) next.delete(column.key);
                    else next.add(column.key);
                    setHidden(next);
                  }}
                >
                  {column.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" onClick={downloadCsv}><Download className="mr-1 h-4 w-4" /> CSV</Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="cursor-pointer whitespace-nowrap px-3 py-2 font-medium" onClick={() => toggleSort("key")}>
                <span className="inline-flex items-center gap-1">{registry.keyLabel}<SortIcon field="key" /></span>
              </th>
              {visible.map((column) => (
                <th
                  key={column.key}
                  title={column.description ?? undefined}
                  className="cursor-pointer whitespace-nowrap px-3 py-2 font-medium"
                  onClick={() => toggleSort(column.key)}
                >
                  <span className="inline-flex items-center gap-1">{column.label}<SortIcon field={column.key} /></span>
                </th>
              ))}
              <th className="cursor-pointer whitespace-nowrap px-3 py-2 font-medium" onClick={() => toggleSort("updatedAt")}>
                <span className="inline-flex items-center gap-1">Updated<SortIcon field="updatedAt" /></span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(result?.entries ?? []).map((entry) => (
              <tr
                key={entry.id}
                className={`cursor-pointer border-t border-border align-top hover:bg-accent/40 ${entry.status === "archived" ? "opacity-60" : ""}`}
                onClick={() => setOpenKey(entry.key)}
              >
                <td className="max-w-[16rem] px-3 py-2 font-medium"><span className="line-clamp-2 break-words">{entry.key}</span></td>
                {visible.map((column) => (
                  <td key={column.key} className={`max-w-[22rem] px-3 py-2 ${column.type === "number" ? "text-right tabular-nums" : ""}`}>
                    <Cell column={column} value={entry.data[column.key]} />
                  </td>
                ))}
                <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{timeAgo(entry.updatedAt)}</td>
              </tr>
            ))}
            {result && result.entries.length === 0 ? (
              <tr>
                <td colSpan={visible.length + 2} className="px-3 py-10 text-center text-sm text-muted-foreground">
                  {q || Object.values(filters).some(Boolean) ? "No entries match." : "No entries yet."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {total === 0 ? "0 entries" : `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, total)} of ${total}`}
          {isFetching ? " · loading…" : ""}
        </span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <Button variant="outline" size="sm" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>

      <EntrySheet companyId={selectedCompanyId} registry={registry} entryKey={openKey} onClose={() => setOpenKey(null)} />
    </div>
  );
}
