// @vitest-environment jsdom

import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workMapSchema, type IssueWorkMapRecord } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import the1440Fixture from "../../lib/__fixtures__/the-1440-work-map.json";
import { OutputsShelf } from "./OutputsShelf";

vi.mock("@/lib/router", () => ({
  Link: ({ children, className, to }: ComponentProps<"a"> & { to?: string }) => <a className={className} href={String(to ?? "#")}>{children}</a>,
}));

let record: IssueWorkMapRecord | null = null;
const buildMock = vi.fn(async () => ({ ...(record as IssueWorkMapRecord), status: "building" }));
vi.mock("../../api/workMaps", () => ({
  workMapsApi: { get: vi.fn(async () => record), build: () => buildMock() },
}));
vi.mock("../../api/issues", () => ({
  issuesApi: {
    listAttachments: vi.fn(async (id: string) => (id === "root"
      ? [{ id: "11111111-1111-4111-8111-111111111111", originalFilename: "snapshot.json", contentType: "application/json", byteSize: 4096, createdAt: new Date() }]
      : [])),
    listDocuments: vi.fn(async (id: string) => (id === "root"
      ? [{ id: "d1", key: "report", title: "Weekly report", body: "# Weekly report\nBatches grew this week", updatedAt: new Date() }]
      : [])),
    listWorkProducts: vi.fn(async () => []),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const the1440 = workMapSchema.parse(the1440Fixture);

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("OutputsShelf", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <OutputsShelf issue={{ id: "root", identifier: "THE-1440", title: "Weekly scan" }} childIssues={[]} />
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  it("groups the task's raw files until an agent explains them", async () => {
    record = null;
    await render();
    const text = container.textContent ?? "";
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Explain with agent"))).toBe(true);
    expect(text).toContain("This task");
    expect(text).toContain("Weekly report");
    expect(text).toContain("Batches grew this week");
    expect(text).toContain("snapshot.json");
    expect(container.querySelector('[aria-label="Filter outputs"] button[aria-pressed="true"]')?.textContent).toBe("All");
    expect(container.querySelector('nav[aria-label="Output mode"] [aria-current="page"]')?.textContent).toBe("Files");
  });

  it("shows the agent-built shelf: stages, badges, preview with numbers, highlights and sources", async () => {
    record = {
      issueId: "root", status: "ready", map: the1440, error: null, buildIssueId: null, buildIssueIdentifier: null,
      builderAgentId: null, generatedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await render();
    const text = container.textContent ?? "";
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Explain with agent"))).toBe(false);
    expect(text).toContain("Final record");
    expect(text).toContain("Deep dives");
    expect(text).toContain("Validation 16/25");
    expect(text).toContain("Sources cited");
    const preview = container.querySelector('aside[aria-label="Preview"]')!;
    expect(preview.textContent).toContain("Weekly YC scan report");
    expect(preview.textContent).toContain("YC batches pulled");
    expect(preview.textContent).toContain("Strongest new theme");
    expect(preview.textContent).toContain("mdhub deep dive · THE-1442");

    // Selecting another card updates the preview.
    const card = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Ember partner candidates"))!;
    await act(async () => card.click());
    expect(container.querySelector('aside[aria-label="Preview"]')!.textContent).toContain("14 established companies");

    // Filtering to sources hides file sections.
    const sources = [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Sources cited"))!;
    await act(async () => sources.click());
    expect(container.textContent).not.toContain("Final record");
    expect(container.textContent).toContain("YC directory (yc-oss)");
  });

  it("Report: offers to have an agent write it, then shows the brief with citations that open the file", async () => {
    const base = {
      issueId: "root", status: "ready" as const, error: null, buildIssueId: null, buildIssueIdentifier: null,
      builderAgentId: null, generatedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    record = { ...base, map: the1440 };
    await render();
    const modeButton = (label: string) =>
      [...container.querySelectorAll('nav[aria-label="Output mode"] button')].find((button) => button.textContent === label) as HTMLButtonElement;
    await act(async () => modeButton("Report").click());
    expect(modeButton("Report").getAttribute("aria-current")).toBe("page");
    expect(container.textContent).toContain("No report yet");
    expect([...container.querySelectorAll("button")].some((button) => button.textContent === "Write the report with an agent")).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    record = {
      ...base,
      map: {
        ...the1440,
        outputs: {
          ...the1440.outputs!,
          report: {
            byline: "Written by the YC Analysis Agent · Dec 21",
            title: "YC & emerging ventures, week of Dec 21",
            summary: "Healthcare admin is the strongest new bet.",
            verdicts: [{ label: "mdhub", value: "16 / 25", tone: "amber" }, { label: "Final score", value: "[Score]", pending: true }],
            sections: [
              { title: "Why it's interesting", width: "half", points: [{ text: "3 of 6 companies show customer proof", refs: [{ label: "Ember · THE-1441", tone: "sky", fileId: "ember-partners" }] }] },
              { title: "Snapshot", width: "full", stats: [{ value: "11", label: "YC batches pulled" }] },
            ],
            builtFrom: [{ label: "Weekly YC scan report", meta: "THE-1440", short: "SC", tone: "violet", fileId: "report" }],
          },
        },
      },
    };
    await render();
    await act(async () => modeButton("Report").click());
    const text = container.textContent ?? "";
    expect(text).toContain("Written by the YC Analysis Agent · Dec 21");
    expect(text).toContain("YC & emerging ventures, week of Dec 21");
    expect(text).toContain("16 / 25");
    expect(text).toContain("Built from 1 output");
    expect(container.querySelector("[data-pending]")?.textContent).toContain("[Score]");

    // A citation opens that file in Files.
    const cite = [...container.querySelectorAll("button")].find((button) => button.textContent === "Ember · THE-1441")!;
    await act(async () => cite.click());
    expect(modeButton("Files").getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('aside[aria-label="Preview"]')!.textContent).toContain("14 established companies");
  });
});
