import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { O11KitCatalogEntry } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { companySkillsApi } from "../api/companySkills";
import { queryKeys } from "../lib/queryKeys";
import { useKitInstall } from "../hooks/useKitInstall";
import { cn } from "../lib/utils";
import { KitImportPreview } from "./KitImportPreview";
import { NewSkillForm } from "./NewSkillForm";
import type { CompanySkillCreateRequest } from "@paperclipai/shared";

export type AddSkillTab = "kits" | "link" | "blank";

const TABS: { id: AddSkillTab; label: string }[] = [
  { id: "kits", label: "o11 kits" },
  { id: "link", label: "From a link" },
  { id: "blank", label: "Blank skill" },
];

export function matchesKitQuery(kit: O11KitCatalogEntry, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [kit.title, kit.slug, kit.summary ?? ""].some((field) => field.toLowerCase().includes(q));
}

export function AddSkillPanel({
  companyId,
  onInstalled,
  onCreate,
  createPending,
  onCancel,
}: {
  companyId: string;
  onInstalled: (firstSkillId: string | null) => void;
  onCreate: (payload: CompanySkillCreateRequest) => void;
  createPending: boolean;
  onCancel: () => void;
}) {
  const [tab, setTab] = useState<AddSkillTab>("kits");
  const [query, setQuery] = useState("");
  const [selectedKitUrl, setSelectedKitUrl] = useState<string | null>(null);
  const [linkSource, setLinkSource] = useState("");

  const catalogQuery = useQuery({
    queryKey: queryKeys.companySkills.o11Kits(companyId),
    queryFn: () => companySkillsApi.o11Kits(companyId),
    retry: false,
  });
  const kits = useMemo(
    () => (catalogQuery.data?.kits ?? []).filter((kit) => matchesKitQuery(kit, query)),
    [catalogQuery.data, query],
  );

  const activeSource = tab === "kits" ? selectedKitUrl ?? "" : tab === "link" ? linkSource : "";
  const install = useKitInstall(companyId, activeSource, onInstalled);

  function renderPreview() {
    return (
      <>
        {install.isKitSource && install.previewQuery.isLoading && (
          <p className="mt-3 text-xs text-muted-foreground">Loading kit preview…</p>
        )}
        {install.isKitSource && install.previewQuery.error && (
          <p className="mt-3 text-xs text-destructive" role="alert">
            {install.previewQuery.error.message}
          </p>
        )}
        {install.kit && (
          <KitImportPreview
            kit={install.kit}
            agents={install.agents}
            allowLicense={install.allowLicense}
            onAllowLicenseChange={install.setAllowLicense}
            selectedWorkflowIds={install.workflowIds}
            onToggleWorkflow={install.toggleWorkflow}
            agentId={install.agentId}
            onAgentChange={install.setAgentId}
          />
        )}
      </>
    );
  }

  return (
    <div className="border-b border-border px-4 py-4" data-testid="add-skill-panel">
      <h2 className="text-sm font-semibold">Add skill</h2>
      <div role="tablist" aria-label="Add skill" className="mt-2 flex gap-1 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "-mb-px border-b-2 px-2 py-1.5 text-xs font-medium",
              tab === t.id
                ? "border-foreground text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "kits" && (
        <div className="mt-3" role="tabpanel" aria-label="o11 kits">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search o11 kits"
            aria-label="Search o11 kits"
            className="h-8 text-sm"
          />
          {catalogQuery.isLoading && <p className="mt-3 text-xs text-muted-foreground">Loading kits…</p>}
          {catalogQuery.error && (
            <p className="mt-3 text-xs text-destructive" role="alert">
              {catalogQuery.error.message}
            </p>
          )}
          {!catalogQuery.isLoading && !catalogQuery.error && kits.length === 0 && (
            <p className="mt-3 text-xs text-muted-foreground">No kits match.</p>
          )}
          <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto" aria-label="o11 kits">
            {kits.map((kit) => (
              <li key={kit.slug}>
                <button
                  type="button"
                  onClick={() => setSelectedKitUrl(kit.url)}
                  aria-pressed={selectedKitUrl === kit.url}
                  className={cn(
                    "w-full rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-accent/40",
                    selectedKitUrl === kit.url ? "border-foreground/40 bg-accent/40" : "border-border",
                  )}
                >
                  <span className="block text-sm font-medium">{kit.title}</span>
                  {kit.summary && <span className="mt-0.5 block text-muted-foreground">{kit.summary}</span>}
                  <span className="mt-1 block text-muted-foreground">
                    {kit.license ?? "No license"} · {kit.skillCount} skill{kit.skillCount === 1 ? "" : "s"} ·{" "}
                    {kit.workflowCount} workflow{kit.workflowCount === 1 ? "" : "s"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {renderPreview()}
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={install.isPending}>
              Cancel
            </Button>
            <Button size="sm" onClick={install.install} disabled={!selectedKitUrl || !install.kit || !install.canInstall}>
              {install.isPending ? "Installing..." : "Install kit"}
            </Button>
          </div>
        </div>
      )}

      {tab === "link" && (
        <div className="mt-3" role="tabpanel" aria-label="From a link">
          <Input
            value={linkSource}
            onChange={(event) => setLinkSource(event.target.value)}
            placeholder="Path, GitHub URL, skills.sh command or o11 kit URL"
            aria-label="Skill source"
            className="h-8 text-sm"
          />
          {renderPreview()}
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={install.isPending}>
              Cancel
            </Button>
            <Button size="sm" onClick={install.install} disabled={!install.canInstall}>
              {install.isPending ? "Adding..." : "Add"}
            </Button>
          </div>
        </div>
      )}

      {tab === "blank" && (
        <div role="tabpanel" aria-label="Blank skill" className="-mx-4 -mb-4">
          <NewSkillForm
            onCreate={onCreate}
            isPending={createPending}
            onCancel={onCancel}
            onUseAsSource={(url) => {
              setLinkSource(url);
              setTab("link");
            }}
            onPickKits={() => setTab("kits")}
          />
        </div>
      )}
    </div>
  );
}
