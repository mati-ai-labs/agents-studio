// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddSkillPanel } from "./AddSkillPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  o11Kits: vi.fn(),
  kitPreview: vi.fn(),
  importFromSource: vi.fn(),
  agentsList: vi.fn(),
  routineCreate: vi.fn(),
  routineTrigger: vi.fn(),
  pushToast: vi.fn(),
}));

vi.mock("../api/companySkills", () => ({
  companySkillsApi: {
    o11Kits: mocks.o11Kits,
    kitPreview: mocks.kitPreview,
    importFromSource: mocks.importFromSource,
  },
}));
vi.mock("../api/agents", () => ({ agentsApi: { list: mocks.agentsList } }));
vi.mock("../api/routines", () => ({
  routinesApi: { create: mocks.routineCreate, createTrigger: mocks.routineTrigger },
}));
vi.mock("../context/ToastContext", () => ({ useToastActions: () => ({ pushToast: mocks.pushToast }) }));
// Radix Select is not drivable in jsdom; a native select keeps the agent picker testable.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select aria-label="Routine agent" value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

const KIT_URL = "https://go.o11.ai/kits/gtm";
const catalog = {
  kits: [
    {
      slug: "gtm", url: KIT_URL, title: "GTM", summary: "Outbound and follow-ups", license: "MIT",
      release: "1.0.0", sellerName: "o11", skillCount: 3, workflowCount: 2,
    },
    {
      slug: "seo", url: "https://go.o11.ai/kits/seo", title: "SEO", summary: null, license: "MIT",
      release: null, sellerName: null, skillCount: 1, workflowCount: 0,
    },
  ],
};
const preview = {
  slug: "gtm", title: "GTM", release: "1.0.0", license: "MIT", effects: ["send"], fileCount: 9,
  skills: ["ostack-setup", "ostack-outbound", "ostack-follow-ups"],
  workflows: [
    { id: "outbound", skill: "ostack-outbound", summary: "Outbound", cron: ["0 8 * * 1-5"] },
    { id: "follow-ups", skill: "ostack-follow-ups", summary: "Follow ups", cron: ["0 9 * * 1-5", "0 15 * * 1-5"] },
  ],
};

function mount(props: Partial<Parameters<typeof AddSkillPanel>[0]> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onInstalled = vi.fn();
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <AddSkillPanel
          companyId="c1"
          onInstalled={onInstalled}
          onCreate={vi.fn()}
          createPending={false}
          onCancel={vi.fn()}
          {...props}
        />
      </QueryClientProvider>,
    );
  });
  return { container, onInstalled };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
const byText = (c: HTMLElement, sel: string, text: string) =>
  Array.from(c.querySelectorAll<HTMLElement>(sel)).find((el) => el.textContent?.includes(text));
function click(el: HTMLElement | undefined) {
  act(() => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("AddSkillPanel", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.o11Kits.mockResolvedValue(catalog);
    mocks.kitPreview.mockResolvedValue(preview);
    mocks.agentsList.mockResolvedValue([{ id: "a1", name: "Growth Lead" }]);
    mocks.importFromSource.mockResolvedValue({
      imported: preview.skills.map((name, i) => ({ id: `s${i}`, name })),
      warnings: [],
      kit: preview,
    });
    mocks.routineCreate.mockResolvedValue({ id: "r1" });
    mocks.routineTrigger.mockResolvedValue({});
  });
  afterEach(() => { document.body.innerHTML = ""; });

  async function openGtm() {
    const ctx = mount();
    await flush();
    click(byText(ctx.container, "ul[aria-label='o11 kits'] button", "GTM"));
    await flush();
    return ctx;
  }
  const installButton = (c: HTMLElement) => byText(c, "button", "Install kit") as HTMLButtonElement;
  function pickAgent(c: HTMLElement) {
    const select = c.querySelector("select") as HTMLSelectElement;
    act(() => {
      select.value = "a1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("defaults to the o11 kits tab and lists kits", async () => {
    const { container } = mount();
    await flush();
    expect(container.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("o11 kits");
    expect(container.textContent).toContain("Outbound and follow-ups");
    expect(container.textContent).toContain("MIT · 3 skills · 2 workflows");
    expect(mocks.o11Kits).toHaveBeenCalledWith("c1");
  });

  it("filters kits with the search box", async () => {
    const { container } = mount();
    await flush();
    type(container.querySelector("input[aria-label='Search o11 kits']")!, "seo");
    expect(container.querySelector("ul[aria-label='o11 kits']")!.textContent).not.toContain("GTM");
  });

  it("shows the kit preview inside the panel when a kit is picked", async () => {
    const { container } = await openGtm();
    expect(mocks.kitPreview).toHaveBeenCalledWith("c1", KIT_URL);
    expect(container.querySelector("[data-testid='kit-preview']")).not.toBeNull();
    expect(container.textContent).toContain("ostack-outbound");
  });

  it("keeps Install disabled until an agent is picked", async () => {
    const { container } = await openGtm();
    expect(installButton(container).disabled).toBe(true);
    expect(container.textContent).toContain("Pick an agent for the routines");
    pickAgent(container);
    expect(installButton(container).disabled).toBe(false);
  });

  it("imports the kit, then creates a paused routine per ticked workflow and reports real counts", async () => {
    const { container, onInstalled } = await openGtm();
    pickAgent(container);
    click(installButton(container));
    await flush();
    expect(mocks.importFromSource).toHaveBeenCalledWith("c1", KIT_URL, { allowProprietary: false });
    expect(mocks.routineCreate).toHaveBeenCalledTimes(2);
    expect(mocks.routineCreate.mock.calls[0][1]).toMatchObject({ status: "paused", assigneeAgentId: "a1" });
    expect(mocks.routineTrigger).toHaveBeenCalledTimes(3);
    expect(mocks.pushToast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "success", body: "3 skills and 2 paused routines added" }),
    );
    expect(onInstalled).toHaveBeenCalledWith("s0");
  });

  it("only creates routines for ticked workflows", async () => {
    const { container } = await openGtm();
    pickAgent(container);
    click(container.querySelector("[aria-label='Create routine for follow-ups']") as HTMLElement);
    click(installButton(container));
    await flush();
    expect(mocks.routineCreate).toHaveBeenCalledTimes(1);
    expect(mocks.pushToast).toHaveBeenCalledWith(
      expect.objectContaining({ body: "3 skills and 1 paused routine added" }),
    );
  });

  it("shows an error toast when a routine fails", async () => {
    mocks.routineCreate.mockRejectedValueOnce(new Error("nope"));
    const { container } = await openGtm();
    pickAgent(container);
    click(installButton(container));
    await flush();
    expect(mocks.pushToast).toHaveBeenCalledWith(expect.objectContaining({ tone: "error", body: "nope" }));
  });

  it("Blank skill hint switches back to the o11 kits tab", async () => {
    const { container } = mount();
    await flush();
    click(byText(container, "[role=tab]", "Blank skill"));
    expect(container.textContent).not.toContain("Install an o11 kit instead");
    type(container.querySelector("input[placeholder='Skill name']")!, "GTM o11 skill");
    click(byText(container, "button", "Install an o11 kit instead"));
    expect(container.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("o11 kits");
  });
});
