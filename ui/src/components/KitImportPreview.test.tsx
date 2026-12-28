// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KitImportPreview, describeKitCron } from "./KitImportPreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const kit = {
  slug: "gtm",
  title: "GTM Kit",
  release: "1.2.0",
  license: "MIT",
  effects: ["read", "send", "spend"],
  skills: ["gtm-outbound"],
  workflows: [{ id: "outbound", skill: "gtm-outbound", summary: "Outbound", cron: ["0 8 * * 1-5"] }],
  fileCount: 12,
};

function render(props: Partial<Parameters<typeof KitImportPreview>[0]> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onAllow = vi.fn();
  const onToggle = vi.fn();
  act(() => {
    root.render(
      <KitImportPreview
        kit={kit}
        agents={[{ id: "a1", name: "Content & Growth Lead" }]}
        allowLicense={false}
        onAllowLicenseChange={onAllow}
        selectedWorkflowIds={[]}
        onToggleWorkflow={onToggle}
        agentId={null}
        onAgentChange={vi.fn()}
        {...props}
      />,
    );
  });
  return { container, root, onAllow, onToggle };
}

describe("KitImportPreview", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("renders title, release, effects badges and schedule text", () => {
    const { container } = render();
    expect(container.textContent).toContain("GTM Kit");
    expect(container.textContent).toContain("1.2.0");
    expect(container.textContent).toContain("Weekdays at 8:00 AM");
    const badge = (e: string) => container.querySelector(`[data-effect="${e}"]`)!;
    expect(badge("send").getAttribute("data-variant")).toBe("destructive");
    expect(badge("spend").getAttribute("data-variant")).toBe("destructive");
    expect(badge("read").getAttribute("data-variant")).toBe("secondary");
  });

  it("does not ask for consent on permissive licenses", () => {
    const { container } = render();
    expect(container.querySelector('[aria-label="Allow this license"]')).toBeNull();
  });

  it("shows the license checkbox for other licenses and reports changes", () => {
    const { container, onAllow } = render({ kit: { ...kit, license: "Proprietary" } });
    expect(container.textContent).toContain("Proprietary");
    const box = container.querySelector('[aria-label="Allow this license"]') as HTMLButtonElement;
    act(() => box.click());
    expect(onAllow).toHaveBeenCalledWith(true);
  });

  it("reports workflow ticks", () => {
    const { container, onToggle } = render();
    act(() => (container.querySelector('[aria-label="Create routine for outbound"]') as HTMLButtonElement).click());
    expect(onToggle).toHaveBeenCalledWith("outbound", true);
  });

  it("shows raw cron for lists and ranges it cannot describe", () => {
    expect(describeKitCron(["7,37 6-23 * * 1-5"])).toBe("7,37 6-23 * * 1-5");
  });

  it("describes multiple windows", () => {
    expect(describeKitCron(["0 8 * * 1-5", "0 14 * * 1-5"])).toContain(" · ");
  });

  it("warns when workflows are selected without an agent", () => {
    const { container } = render({ selectedWorkflowIds: ["outbound"], agentId: null });
    expect(container.textContent).toContain("Pick an agent for the routines, or untick them.");
  });

  it("does not warn with an agent or no selected workflows", () => {
    expect(render({ selectedWorkflowIds: ["outbound"], agentId: "a1" }).container.textContent).not.toContain("Pick an agent");
    expect(render({ selectedWorkflowIds: [], agentId: null }).container.textContent).not.toContain("Pick an agent");
  });
});
