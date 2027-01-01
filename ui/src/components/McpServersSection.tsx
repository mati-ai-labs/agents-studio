/**
 * @fileoverview "MCP servers" section of the Connectors page: lists hosted MCP connections and lets an
 * operator add one by URL (redirecting to the provider's sign-in). New tools stay quarantined until reviewed.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plug, Plus } from "lucide-react";
import { ApiError } from "@/api/client";
import { mcpServersApi, countAwaitingReview } from "@/api/mcpServers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function validateMcpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Enter the server URL.";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "Enter a valid URL, for example https://mcp.example.com/mcp.";
  }
  if (url.protocol !== "https:") return "The URL must start with https://.";
  return null;
}

export function redirectTo(url: string) {
  window.location.assign(url);
}

function ConnectionRow({ connection }: { connection: { id: string; name: string; status?: string; url: string } }) {
  const { data: catalog, error } = useQuery({
    queryKey: ["mcp-server-catalog", connection.id],
    queryFn: () => mcpServersApi.listCatalog(connection.id),
  });
  const awaiting = catalog ? countAwaitingReview(catalog) : 0;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3" data-testid="mcp-server-row">
      <div className="min-w-0">
        <p className="text-sm font-medium">{connection.name}</p>
        <p className="truncate text-xs text-muted-foreground">{connection.url}</p>
      </div>
      <div className="flex items-center gap-2">
        {connection.status ? <Badge variant="outline">{connection.status}</Badge> : null}
        {error ? <span className="text-xs text-destructive">Could not load tools</span> : null}
        {awaiting > 0 ? (
          <Badge variant="secondary">
            {awaiting} new {awaiting === 1 ? "tool needs" : "tools need"} review
          </Badge>
        ) : null}
      </div>
    </li>
  );
}

export function McpServersSection({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [needsClientId, setNeedsClientId] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const connections = useQuery({
    queryKey: ["mcp-servers", companyId],
    queryFn: () => mcpServersApi.listConnections(companyId),
  });
  const gallery = useQuery({
    queryKey: ["mcp-gallery", companyId],
    queryFn: () => mcpServersApi.listGallery(companyId),
  });
  const higgsfield = gallery.data?.find((app) => app.slug === "higgsfield");
  const servers = (connections.data ?? [])
    .filter((c) => c.transport === "mcp_remote")
    .map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status ?? c.healthStatus,
      url: typeof c.transportConfig?.url === "string" ? c.transportConfig.url : "",
    }));

  function resetDialog() {
    setUrl("");
    setUrlError(null);
    setClientId("");
    setNeedsClientId(false);
    setSubmitError(null);
  }

  async function connect(input: { link?: string; galleryKey?: string; oauthClientId?: string }) {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await mcpServersApi.connect(companyId, input);
      await queryClient.invalidateQueries({ queryKey: ["mcp-servers", companyId] });
      if (result.auth?.startUrl) {
        redirectTo(result.auth.startUrl);
        return;
      }
      setOpen(false);
      resetDialog();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422 && (err.body as { code?: string } | null)?.code === "oauth_client_id_required") {
        setNeedsClientId(true);
      }
      setSubmitError(err instanceof Error ? err.message : "Could not connect to the server.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const invalid = validateMcpUrl(url);
    setUrlError(invalid);
    if (invalid) return;
    if (needsClientId && !clientId.trim()) {
      setSubmitError("Enter the client ID from the provider's developer settings.");
      return;
    }
    await connect({ link: url.trim(), ...(needsClientId ? { oauthClientId: clientId.trim() } : {}) });
  }

  return (
    <section className="space-y-3" aria-labelledby="mcp-servers-heading">
      <div className="flex items-center justify-between">
        <h2 id="mcp-servers-heading" className="flex items-center gap-2 text-lg font-semibold">
          <Plug className="h-5 w-5 text-muted-foreground" /> MCP servers
        </h2>
        <div className="flex items-center gap-2">
          {higgsfield ? (
            <Button variant="outline" size="sm" disabled={submitting} onClick={() => { setSubmitError(null); void connect({ galleryKey: "higgsfield" }); }}>
              Connect {higgsfield.name}
            </Button>
          ) : null}
          <Button size="sm" onClick={() => { resetDialog(); setOpen(true); }}>
            <Plus className="mr-1 h-4 w-4" /> Add MCP server by URL
          </Button>
        </div>
      </div>
      {!open && submitError ? <p role="alert" className="text-sm text-destructive">{submitError}</p> : null}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Hosted MCP servers</CardTitle>
          <CardDescription>
            Newly discovered tools stay blocked until you review them.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {connections.isLoading ? (
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          ) : connections.error ? (
            <p role="alert" className="text-sm text-destructive">
              {connections.error instanceof Error ? connections.error.message : "Could not load MCP servers."}
            </p>
          ) : servers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No MCP servers connected yet.</p>
          ) : (
            <ul className="space-y-2">
              {servers.map((s) => <ConnectionRow key={s.id} connection={s} />)}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) resetDialog(); }}>
        <DialogContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Add MCP server by URL</DialogTitle>
              <DialogDescription>
                Paste the server's https URL. You will be sent to the provider to sign in.
              </DialogDescription>
            </DialogHeader>
            <label className="block space-y-1">
              <span className="text-sm font-medium">Server URL</span>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
                aria-invalid={!!urlError}
                autoFocus
              />
              {urlError ? <span role="alert" className="text-xs text-destructive">{urlError}</span> : null}
            </label>
            {needsClientId ? (
              <label className="block space-y-1">
                <span className="text-sm font-medium">Client ID</span>
                <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="OAuth client ID" />
              </label>
            ) : null}
            {submitError ? <p role="alert" className="text-sm text-destructive">{submitError}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                {needsClientId ? "Retry with client ID" : "Connect"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
