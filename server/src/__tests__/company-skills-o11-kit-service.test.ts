import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { companies, companySkills, createDb } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { companySkillService } from "../services/company-skills.js";
import type { O11Fetch } from "../services/o11-kit.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

const manifest = readFileSync(new URL("./fixtures/o11-kit-gtm-manifest.json", import.meta.url), "utf8");
const kitMd = readFileSync(new URL("./fixtures/o11-kit-gtm-kit.md", import.meta.url), "utf8");

function makeFetch(version: string): O11Fetch {
  return async (url) => {
    if (url === "https://go.o11.ai/v1/kits/gtm") return new Response(manifest);
    if (url.endsWith("/raw/kit.md")) return new Response(kitMd);
    const p = decodeURIComponent(url.split("/raw/")[1]!);
    if (p.endsWith("SKILL.md")) {
      const name = p.split("/")[1]!;
      return new Response(`---\nname: ${name}\ndescription: ${name} ${version}\n---\n\n# ${name} ${version}\n`);
    }
    return new Response(`ref ${p} ${version}`);
  };
}

describeEmbeddedPostgres("companySkillService o11 kit import", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-o11-kit-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterEach(async () => {
    await db.delete(companySkills);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seedCompany() {
    const companyId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "Kit Co",
      issuePrefix: `K${companyId.replaceAll("-", "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    return companyId;
  }

  it("imports the gtm kit with reference files and re-imports idempotently", async () => {
    const companyId = await seedCompany();
    const svc = companySkillService(db);
    const first = await svc.importFromSource(companyId, "https://go.o11.ai/kits/gtm", { fetch: makeFetch("v1") });

    expect(first.imported.map((s) => s.slug).sort()).toEqual(["ostack-follow-ups", "ostack-outbound", "ostack-setup"]);
    expect(first.kit?.workflows).toHaveLength(2);
    const outbound = first.imported.find((s) => s.slug === "ostack-outbound")!;
    expect(outbound.sourceType).toBe("url");
    expect(outbound.metadata).toMatchObject({ sourceKind: "o11_kit", kitSlug: "gtm", license: "MIT" });
    expect(outbound.fileInventory.map((f) => f.path).sort()).toEqual([
      "SKILL.md",
      "references/coaching.md",
      "references/tam-sources.md",
      "references/writing.md",
    ]);
    const ref = await svc.readFile(companyId, outbound.id, "references/writing.md");
    expect(ref?.content).toBe("ref skills/ostack-outbound/references/writing.md v1");

    const second = await svc.importFromSource(companyId, "https://go.o11.ai/kits/gtm", { fetch: makeFetch("v2") });
    expect(second.imported.map((s) => s.id).sort()).toEqual(first.imported.map((s) => s.id).sort());
    // Bundled skills are seeded alongside; count only the kit's rows.
    const rows = (await db.select().from(companySkills)).filter(
      (row) => row.sourceLocator === "https://go.o11.ai/kits/gtm",
    );
    expect(rows).toHaveLength(3);
    const updated = await svc.readFile(companyId, outbound.id, "references/writing.md");
    expect(updated?.content).toContain("v2");
  });

  it("blocks non-permissive licenses without allowProprietary", async () => {
    const companyId = await seedCompany();
    const svc = companySkillService(db);
    const f: O11Fetch = async (url) =>
      url.endsWith("/v1/kits/gtm") ? new Response(JSON.stringify({ ...JSON.parse(manifest), license: "Proprietary" })) : makeFetch("v1")(url);
    await expect(svc.importFromSource(companyId, "https://go.o11.ai/kits/gtm", { fetch: f })).rejects.toMatchObject({ status: 422 });
    await expect(
      svc.importFromSource(companyId, "https://go.o11.ai/kits/gtm", { fetch: f, allowProprietary: true }),
    ).resolves.toMatchObject({ imported: expect.any(Array) });
  });

  it("previews non-permissive kits so the license can be shown for consent", async () => {
    const svc = companySkillService(db);
    const f: O11Fetch = async (url) =>
      url.endsWith("/v1/kits/gtm") ? new Response(JSON.stringify({ ...JSON.parse(manifest), license: "Proprietary" })) : makeFetch("v1")(url);
    await expect(svc.previewKit("https://go.o11.ai/kits/gtm", { fetch: f })).resolves.toMatchObject({
      slug: "gtm",
      license: "Proprietary",
    });
  });
});
