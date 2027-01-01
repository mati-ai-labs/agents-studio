// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { McpServersSection, validateMcpUrl } from "./McpServersSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  listGallery: vi.fn(),
  connect: vi.fn(),
  listCatalog: vi.fn(),
}));
const assign = vi.hoisted(() => vi.fn());

vi.mock("@/api/mcpServers", async () => {
  const actual = await vi.importActual<typeof import("@/api/mcpServers")>("@/api/mcpServers");
  return { ...actual, mcpServersApi: api };
});

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("McpServersSection", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(async () => {
    vi.clearAllMocks();
    Object.defineProperty(window, "location", { value: { ...window.location, assign }, writable: true });
    api.listConnections.mockResolvedValue([
      { id: "c1", name: "Higgsfield", transport: "mcp_remote", status: "active", healthStatus: "healthy", transportConfig: { url: "https://mcp.higgsfield.ai/mcp" } },
      { id: "c2", name: "REST", transport: "rest_api", healthStatus: "healthy", transportConfig: {} },
    ]);
    api.listGallery.mockResolvedValue([]);
    api.listCatalog.mockResolvedValue([
      { status: "quarantined" }, { status: "quarantined" }, { status: "active" },
    ]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(<QueryClientProvider client={qc}><McpServersSection companyId="co1" /></QueryClientProvider>);
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function openDialog() {
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Add MCP server by URL"))!;
    await act(async () => { add.click(); });
  }
  const dialogInput = (i = 0) => document.body.querySelectorAll<HTMLInputElement>("[role=dialog] input")[i];
  const submit = async () => {
    const form = document.body.querySelector("[role=dialog] form")!;
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
  };

  it("validates that the URL is https", () => {
    expect(validateMcpUrl("")).toMatch(/Enter the server URL/);
    expect(validateMcpUrl("not a url")).toMatch(/valid URL/);
    expect(validateMcpUrl("http://mcp.example.com")).toMatch(/https/);
    expect(validateMcpUrl("https://mcp.higgsfield.ai/mcp")).toBeNull();
  });

  it("lists only mcp_remote connections with the awaiting-review count", async () => {
    // The per-row catalog query resolves after the rows render, so wait for it.
    for (let i = 0; i < 20 && !container.textContent?.includes("need review"); i++) await flush();
    const rows = container.querySelectorAll("[data-testid=mcp-server-row]");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("2 new tools need review");
  });

  it("blocks submit on an invalid URL", async () => {
    await openDialog();
    await act(async () => { setInput(dialogInput(), "http://insecure.example.com"); });
    await submit();
    expect(api.connect).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("must start with https://");
  });

  it("redirects to the authorization URL on success", async () => {
    api.connect.mockResolvedValue({ auth: { kind: "oauth", startUrl: "https://auth.example.com/authorize" } });
    await openDialog();
    await act(async () => { setInput(dialogInput(), "https://mcp.higgsfield.ai/mcp"); });
    await submit();
    expect(api.connect).toHaveBeenCalledWith("co1", { link: "https://mcp.higgsfield.ai/mcp" });
    expect(assign).toHaveBeenCalledWith("https://auth.example.com/authorize");
  });

  it("asks for a client ID on oauth_client_id_required and retries with it", async () => {
    api.connect
      .mockRejectedValueOnce(new ApiError("No OAuth client ID is available. Enter a client ID.", 422, { code: "oauth_client_id_required" }))
      .mockResolvedValueOnce({ auth: { kind: "oauth", startUrl: "https://auth.example.com/a" } });
    await openDialog();
    await act(async () => { setInput(dialogInput(), "https://mcp.example.com/mcp"); });
    await submit();
    expect(document.body.textContent).toContain("Enter a client ID");
    expect(dialogInput(1)).toBeTruthy();
    await act(async () => { setInput(dialogInput(1), "client-123"); });
    await submit();
    expect(api.connect).toHaveBeenLastCalledWith("co1", { link: "https://mcp.example.com/mcp", oauthClientId: "client-123" });
    expect(assign).toHaveBeenCalledWith("https://auth.example.com/a");
  });

  it("shows other backend errors without redirecting", async () => {
    api.connect.mockRejectedValue(new ApiError("Client registration failed", 502, { code: "oauth_client_registration_failed" }));
    await openDialog();
    await act(async () => { setInput(dialogInput(), "https://mcp.example.com/mcp"); });
    await submit();
    expect(document.body.textContent).toContain("Client registration failed");
    expect(assign).not.toHaveBeenCalled();
    expect(dialogInput(1)).toBeUndefined();
  });
});
