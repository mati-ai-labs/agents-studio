import { describe, expect, it } from "vitest";
import type { IssueAttachment, IssueDocument, IssueWorkProduct } from "@paperclipai/shared";
import { buildFallbackOutputs, countShelf, outputFilterGroup, outputHref, outputKindFromName, withTaskDocuments } from "./outputs-shelf";

describe("outputs shelf", () => {
  it("detects file kinds", () => {
    expect(outputKindFromName("source_pack.json")).toBe("json");
    expect(outputKindFromName("report.md")).toBe("md");
    expect(outputKindFromName("hero.png", "image/png")).toBe("image");
    expect(outputKindFromName("deck.pdf")).toBe("pdf");
    expect(outputFilterGroup("csv")).toBe("data");
    expect(outputFilterGroup("md")).toBe("text");
  });

  it("links attachments, documents and urls", () => {
    expect(outputHref({ source: { type: "attachment", attachmentId: "11111111-1111-4111-8111-111111111111" } }))
      .toEqual({ href: "/api/attachments/11111111-1111-4111-8111-111111111111/content", download: true, internal: false });
    expect(outputHref({ source: { type: "document", issueId: "i1", key: "partner candidates" } }, new Map([["i1", "THE-1442"]]))?.href)
      .toBe("/issues/THE-1442#document-partner%20candidates");
  });

  it("groups raw files by task, skipping bookkeeping documents", () => {
    const issue = { id: "root", identifier: "THE-1440", title: "Weekly scan" };
    const child = { id: "child", identifier: "THE-1442", title: "Slipstream: mdhub" };
    const doc = (key: string, body: string) => ({ id: `d-${key}`, key, title: null, body, updatedAt: new Date() }) as unknown as IssueDocument;
    const data = new Map([
      ["root", {
        documents: [doc("report", "# Weekly scan\nWinter 2027 grew"), doc("continuation-summary", "x")],
        attachments: [{ id: "a1", originalFilename: "snapshot.json", contentType: "application/json", byteSize: 2048, createdAt: new Date() } as unknown as IssueAttachment],
        workProducts: [],
      }],
      ["child", {
        documents: [doc("partner-candidates", "15 partners")],
        attachments: [],
        workProducts: [{ id: "w1", title: "Live site", url: "https://example.com", type: "preview_url", createdAt: new Date() } as unknown as IssueWorkProduct],
      }],
    ]);
    const outputs = buildFallbackOutputs(issue, [child], data);
    expect(outputs.sections.map((section) => [section.title, section.files.map((file) => [file.name, file.kind])])).toEqual([
      ["This task", [["report", "md"], ["snapshot.json", "json"]]],
      ["Slipstream: mdhub", [["partner-candidates", "md"], ["Live site", "link"]]],
    ]);
    expect(outputs.sections[0]!.files[0]!.description).toBe("Winter 2027 grew");
    expect(countShelf(outputs)).toMatchObject({ total: 4, byGroup: { text: 2, data: 1, links: 1 } });
  });

  const doc = (key: string, body: string) => ({ id: `d-${key}`, key, title: null, body, updatedAt: new Date() }) as unknown as IssueDocument;

  it("lists the task's plan first but keeps sub-task plans and system documents out", () => {
    const issue = { id: "root", identifier: "THE-1440", title: "Weekly scan" };
    const child = { id: "child", identifier: "THE-1442", title: "Slipstream: mdhub" };
    const empty = { attachments: [], workProducts: [] };
    const outputs = buildFallbackOutputs(issue, [child], new Map([
      ["root", { ...empty, documents: [doc("report", "Report"), doc("plan", "1. Pull batches"), doc("pipeline-case-body", "x")] }],
      ["child", { ...empty, documents: [doc("plan", "Child plan"), doc("partners", "15 partners")] }],
    ]));
    expect(outputs.sections.map((section) => section.files.map((file) => file.name))).toEqual([["plan", "report"], ["partners"]]);
  });

  it("adds the task's documents an agent-built shelf left out, so none goes missing", () => {
    const issue = { id: "root", identifier: "THE-1440" };
    const agentBuilt = {
      sections: [{
        id: "final", title: "Final record",
        files: [{ id: "f1", name: "Weekly report", kind: "md" as const, description: "x", source: { type: "document" as const, issueId: "root", key: "report" } }],
      }],
    };
    const merged = withTaskDocuments(agentBuilt, issue, [doc("report", "x"), doc("plan", "1. Pull"), doc("innovation-queue", "Partners sent"), doc("continuation-summary", "x")], { agentBuilt: true });
    expect(merged.sections.map((section) => [section.title, section.files.map((file) => file.name)])).toEqual([
      ["Final record", ["Weekly report"]],
      ["More documents on this task", ["plan", "innovation-queue"]],
    ]);
    expect(merged.sections[1]!.files[1]!.source).toEqual({ type: "document", issueId: "root", key: "innovation-queue" });
    // Nothing missing: unchanged.
    expect(withTaskDocuments(agentBuilt, issue, [doc("report", "x")])).toBe(agentBuilt);
    // A plan kept in the description (legacy) shows too.
    expect(withTaskDocuments(agentBuilt, issue, [], { legacyPlan: { key: "plan", body: "Old plan", source: "issue_description" } })
      .sections[1]!.files.map((file) => file.name)).toEqual(["plan"]);
  });
});
