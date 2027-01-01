// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolHealthAgent } from "@paperclipai/shared";
import { RunToolsLine, ToolHealthBanner } from "./ToolHealth";

vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompanyId: "company-1", selectedCompany: { id: "company-1", issuePrefix: "PAP", name: "Paperclip" } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;

function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<MemoryRouter>{node}</MemoryRouter>);
  });
  return container;
}

afterEach(() => {
  container?.remove();
  container = null;
});

const server = (over: Record<string, unknown> = {}) => ({
  name: "google-workspace",
  source: "user",
  connected: 1,
  failed: 0,
  other: 0,
  lastFailedRunId: null,
  lastFailedAt: null,
  ...over,
});
const health = (servers: ToolHealthAgent["servers"], runsWithData = 8): ToolHealthAgent => ({
  agentId: "a1",
  runsWithData,
  servers,
});

describe("RunToolsLine", () => {
  it("renders nothing when mcpServers is absent", () => {
    expect(render(<RunToolsLine resultJson={{ summary: "x" }} />).innerHTML).toBe("");
    expect(render(<RunToolsLine resultJson={null} />).innerHTML).toBe("");
  });

  it("lists connected servers without failure styling", () => {
    const c = render(
      <RunToolsLine resultJson={{ mcpServers: [{ name: "github", status: "connected", source: "user" }] }} />,
    );
    expect(c.textContent).toContain("github");
    expect(c.textContent).not.toContain("failed");
    expect(c.querySelector(".text-destructive")).toBeNull();
  });

  it("shows a failed server in the destructive colour with its source", () => {
    const c = render(
      <RunToolsLine
        resultJson={{
          mcpServers: [
            { name: "github", status: "connected", source: "user" },
            { name: "google-workspace", status: "failed", source: "user" },
          ],
        }}
      />,
    );
    const bad = c.querySelector(".text-destructive");
    expect(bad?.textContent).toBe("google-workspace (user) failed");
  });
});

describe("ToolHealthBanner", () => {
  it("renders nothing with no data", () => {
    expect(render(<ToolHealthBanner health={null} agentRouteId="a" />).innerHTML).toBe("");
    expect(render(<ToolHealthBanner health={health([], 0)} agentRouteId="a" />).innerHTML).toBe("");
  });

  it("renders nothing when failures are below the threshold", () => {
    const c = render(<ToolHealthBanner health={health([server({ failed: 1 })])} agentRouteId="a" />);
    expect(c.innerHTML).toBe("");
  });

  it("warns at the threshold and links to the last failed run", () => {
    const c = render(
      <ToolHealthBanner health={health([server({ failed: 2, lastFailedRunId: "run-9" })])} agentRouteId="agent-x" />,
    );
    expect(c.textContent).toContain("google-workspace failed to start in 2 of the last 8 runs");
    expect(c.querySelector("a")?.getAttribute("href")).toContain("/agents/agent-x/runs/run-9");
  });

  it("does not warn when all servers are connected", () => {
    const c = render(<ToolHealthBanner health={health([server({ connected: 8 })])} agentRouteId="a" />);
    expect(c.innerHTML).toBe("");
  });
});
