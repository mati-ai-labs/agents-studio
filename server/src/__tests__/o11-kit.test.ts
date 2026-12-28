import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  assertKitLicenseAllowed,
  assertKitSizeCaps,
  buildKitSummary,
  fetchO11KitCatalog,
  getO11KitCatalog,
  parseO11KitCatalog,
  resetO11KitCatalogCache,
  loadO11Kit,
  parseKitMdWorkflows,
  parseO11KitManifest,
  parseO11KitSource,
  previewO11Kit,
  scheduleToCron,
  selectKitSkillFiles,
  type O11Fetch,
} from "../services/o11-kit.js";

const manifestJson = JSON.parse(
  readFileSync(new URL("./fixtures/o11-kit-gtm-manifest.json", import.meta.url), "utf8"),
);
const kitMd = readFileSync(new URL("./fixtures/o11-kit-gtm-kit.md", import.meta.url), "utf8");

function fakeFetch(overrides: Record<string, Response | ((url: string) => Response)> = {}, calls: string[] = []): O11Fetch {
  return async (url) => {
    calls.push(url);
    const override = overrides[url];
    if (override) return typeof override === "function" ? override(url) : override;
    if (url === "https://go.o11.ai/v1/kits/gtm") return new Response(JSON.stringify(manifestJson));
    if (url === "https://go.o11.ai/v1/kits/gtm/raw/kit.md") return new Response(kitMd);
    if (url.startsWith("https://go.o11.ai/v1/kits/gtm/raw/skills/")) return new Response(`content of ${url}`);
    return new Response("nope", { status: 404 });
  };
}

describe("o11 kit source parsing and host allow-list", () => {
  it("recognises kit URLs and ignores everything else", () => {
    expect(parseO11KitSource("https://go.o11.ai/kits/gtm")).toBe("gtm");
    expect(parseO11KitSource(" https://go.o11.ai/kits/gtm/ ")).toBe("gtm");
    expect(parseO11KitSource("https://example.com/kits/gtm")).toBeNull();
    expect(parseO11KitSource("https://go.o11.ai/skill.md")).toBeNull();
    expect(parseO11KitSource("https://github.com/o/r")).toBeNull();
    expect(parseO11KitSource("/local/path")).toBeNull();
    expect(parseO11KitSource("https://go.o11.ai.evil.com/kits/gtm")).toBeNull();
  });

  it("rejects plain http and ports on the o11 host", () => {
    expect(() => parseO11KitSource("http://go.o11.ai/kits/gtm")).toThrow(/https/);
    expect(() => parseO11KitSource("https://go.o11.ai:8443/kits/gtm")).toThrow();
  });

  it("refuses redirects off host", async () => {
    const f = fakeFetch({
      "https://go.o11.ai/v1/kits/gtm": new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }),
    });
    await expect(previewO11Kit("gtm", { fetch: f })).rejects.toMatchObject({ details: { reason: "kit_redirect" } });
  });
});

describe("o11 manifest parsing", () => {
  it("parses the gtm fixture", () => {
    const m = parseO11KitManifest(manifestJson, "gtm");
    expect(m.title).toBe("Outbound");
    expect(m.license).toBe("MIT");
    expect(m.effects).toEqual(["read", "write", "send", "spend"]);
    expect(m.skills).toEqual(["ostack-follow-ups", "ostack-outbound", "ostack-setup"]);
  });

  it("accepts the live API manifest, which has no kit version field", () => {
    expect("kit" in manifestJson).toBe(false);
    expect(parseO11KitManifest({ ...manifestJson, kit: null }, "gtm").slug).toBe("gtm");
    expect(parseO11KitManifest({ ...manifestJson, kit: 1 }, "gtm").slug).toBe("gtm");
  });

  it("fails clearly on other manifest versions and slug mismatch", () => {
    expect(() => parseO11KitManifest({ ...manifestJson, kit: 2 })).toThrow(/kit format 1/);
    expect(() => parseO11KitManifest({ ...manifestJson, kit: "2" })).toThrow(/kit format 1/);
    expect(() => parseO11KitManifest(manifestJson, "other")).toThrow(/does not match/);
    expect(() => parseO11KitManifest([])).toThrow();
  });

  it("selects only skill files for listed skills and drops traversal paths", () => {
    const m = parseO11KitManifest({
      ...manifestJson,
      files: [...manifestJson.files, { path: "skills/ostack-setup/../../x.md", bytes: 1 }, { path: "skills/other/SKILL.md", bytes: 1 }],
    });
    const files = selectKitSkillFiles(m).map((f) => f.path);
    expect(files).toHaveLength(9);
    expect(files).toContain("skills/ostack-outbound/references/writing.md");
    expect(files).not.toContain("kit.md");
    expect(files.some((p) => p.includes(".."))).toBe(false);
    expect(files.some((p) => p.startsWith("skills/other"))).toBe(false);
  });

  it("requires SKILL.md for each listed skill", () => {
    const m = parseO11KitManifest({ ...manifestJson, files: [{ path: "kit.md", bytes: 1 }] });
    expect(() => selectKitSkillFiles(m)).toThrow(/no skills\/ostack/);
  });
});

describe("schedule to cron", () => {
  it("converts at-time schedules", () => {
    expect(scheduleToCron({ days: "weekdays", at: "08:00" })).toBe("0 8 * * 1-5");
    expect(scheduleToCron({ days: "weekends", at: "21:30" })).toBe("30 21 * * 0,6");
    expect(scheduleToCron({ at: "00:00" })).toBe("0 0 * * *");
    expect(scheduleToCron({ days: "mon, wed", at: "09:15" })).toBe("15 9 * * 1,3");
  });

  it("converts every-N-minutes windows", () => {
    expect(scheduleToCron({ days: "weekdays", every_minutes: 30, from: "06:00", to: "24:00", offset: 7 })).toBe(
      "7,37 6-23 * * 1-5",
    );
    expect(scheduleToCron({ days: "weekends", every_minutes: 60, from: "06:00", to: "24:00", offset: 7 })).toBe(
      "7 6-23 * * 0,6",
    );
    expect(scheduleToCron({ every_minutes: 15 })).toBe("0,15,30,45 * * * *");
    expect(scheduleToCron({ days: "weekdays", every_minutes: 120, from: "08:00", to: "18:00" })).toBe("0 8,10,12,14,16 * * 1-5");
  });

  it("rejects unsupported input", () => {
    expect(() => scheduleToCron({ days: "someday", at: "08:00" })).toThrow();
    expect(() => scheduleToCron({ at: "25:00" })).toThrow();
    expect(() => scheduleToCron({ every_minutes: 30, from: "10:00", to: "08:00" })).toThrow();
  });

  it("builds both gtm workflows with one cron per window", () => {
    const summary = buildKitSummary(parseO11KitManifest(manifestJson), kitMd);
    expect(summary.workflows).toEqual([
      expect.objectContaining({ id: "outbound", skill: "ostack-outbound", cron: ["0 8 * * 1-5"] }),
      expect.objectContaining({
        id: "follow-ups",
        skill: "ostack-follow-ups",
        cron: ["7,37 6-23 * * 1-5", "7 6-23 * * 0,6"],
      }),
    ]);
    expect(summary.effects).toContain("send");
  });

  it("parses block-style schedules in kit.md", () => {
    const md = `---\nkit: 1\nworkflows:\n  - id: a\n    skill: s\n    schedule:\n      - days: weekdays\n        at: "09:00"\n      - days: weekends\n        at: "10:00"\n    per_audience: true\n  - id: b\n    skill: t\n---\nbody`;
    const wfs = parseKitMdWorkflows(md);
    expect(wfs).toHaveLength(2);
    expect(wfs[0]!.schedules.map(scheduleToCron)).toEqual(["0 9 * * 1-5", "0 10 * * 0,6"]);
    expect(wfs[1]!.schedules).toEqual([]);
  });
});

describe("license gate and size caps", () => {
  it("allows permissive licenses and blocks others unless allowProprietary", () => {
    for (const l of ["MIT", "Apache-2.0", "BSD-3-Clause", "bsd-2-clause"]) {
      expect(() => assertKitLicenseAllowed(l, false)).not.toThrow();
    }
    for (const l of ["Proprietary", "GPL-3.0", null]) {
      expect(() => assertKitLicenseAllowed(l, false)).toThrow(/licensed/);
      expect(() => assertKitLicenseAllowed(l, true)).not.toThrow();
    }
  });

  it("returns 422 for the license gate through preview", async () => {
    const f: O11Fetch = async (url) =>
      url.endsWith("/v1/kits/gtm") ? new Response(JSON.stringify({ ...manifestJson, license: "Proprietary" })) : new Response("", { status: 404 });
    await expect(previewO11Kit("gtm", { fetch: f })).rejects.toMatchObject({ status: 422 });
    await expect(previewO11Kit("gtm", { fetch: fakeFetch(), allowProprietary: false })).resolves.toBeTruthy();
  });

  it("enforces file count and byte caps", () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ path: `skills/a/f${i}.md`, bytes: 1 }));
    expect(() => assertKitSizeCaps(many)).toThrow(/limit is 50/);
    expect(() => assertKitSizeCaps(many.slice(0, 50))).not.toThrow();
    expect(() => assertKitSizeCaps([{ path: "skills/a/SKILL.md", bytes: 1024 * 1024 + 1 }])).toThrow(/limit is/);
  });

  it("enforces the byte cap on real downloads even if the manifest lies", async () => {
    const big = "x".repeat(600 * 1024);
    const f = fakeFetch({
      "https://go.o11.ai/v1/kits/gtm/raw/skills/ostack-setup/SKILL.md": new Response(big),
      "https://go.o11.ai/v1/kits/gtm/raw/skills/ostack-outbound/SKILL.md": new Response(big),
    });
    await expect(loadO11Kit("gtm", { fetch: f })).rejects.toMatchObject({ details: { reason: "kit_too_large" } });
  });
});

describe("loadO11Kit", () => {
  it("downloads every skill file and nothing else", async () => {
    const calls: string[] = [];
    const kit = await loadO11Kit("gtm", { fetch: fakeFetch({}, calls) });
    expect(kit.fileCount).toBe(9);
    expect(Object.keys(kit.files).sort()).toContain("skills/ostack-setup/references/first-run.md");
    expect(calls.some((u) => u.includes("visuals") || u.includes("steps/"))).toBe(false);
    expect(calls.every((u) => u.startsWith("https://go.o11.ai/"))).toBe(true);
  });
});

describe("o11 kit catalogue", () => {
  const catalogJson = JSON.parse(
    readFileSync(new URL("./fixtures/o11-kits-catalog.json", import.meta.url), "utf8"),
  );
  beforeEach(() => resetO11KitCatalogCache());

  it("parses the live shape", () => {
    const kits = parseO11KitCatalog(catalogJson);
    const gtm = kits.find((k) => k.slug === "gtm")!;
    expect(gtm).toEqual({
      slug: "gtm",
      url: "https://go.o11.ai/kits/gtm",
      title: "Outbound",
      summary: expect.stringContaining("qualify leads"),
      license: "MIT",
      release: expect.any(String),
      sellerName: "o11",
      skillCount: 3,
      workflowCount: 2,
    });
  });

  it("drops malformed entries instead of failing the list", () => {
    const kits = parseO11KitCatalog({
      kits: [null, "x", { slug: "Bad Slug", title: "t" }, { slug: "no-title" }, { slug: "ok", title: "Ok" }],
    });
    expect(kits).toHaveLength(1);
    expect(kits[0]).toMatchObject({ slug: "ok", summary: null, sellerName: null, skillCount: 0, workflowCount: 0 });
  });

  it("only calls go.o11.ai and does not follow redirects", async () => {
    const calls: string[] = [];
    const f: O11Fetch = async (url, init) => {
      calls.push(`${url}|${init?.redirect}`);
      return new Response(JSON.stringify(catalogJson));
    };
    await fetchO11KitCatalog(f);
    expect(calls).toEqual(["https://go.o11.ai/v1/kits|manual"]);
    const redirect: O11Fetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example/kits" } });
    await expect(fetchO11KitCatalog(redirect)).rejects.toMatchObject({ details: { reason: "kit_redirect" } });
  });

  it("maps upstream 5xx and bad bodies to 502", async () => {
    await expect(fetchO11KitCatalog(async () => new Response("boom", { status: 503 }))).rejects.toMatchObject({
      status: 502,
    });
    await expect(fetchO11KitCatalog(async () => new Response("<html>"))).rejects.toMatchObject({ status: 502 });
    await expect(fetchO11KitCatalog(async () => new Response("{}"))).rejects.toMatchObject({ status: 502 });
  });

  it("caches for 5 minutes and does not cache failures", async () => {
    let n = 0;
    const f: O11Fetch = async () => {
      n += 1;
      return new Response(JSON.stringify(catalogJson));
    };
    let t = 1_000;
    await getO11KitCatalog(f, () => t);
    t += 4 * 60_000;
    await getO11KitCatalog(f, () => t);
    expect(n).toBe(1);
    t += 2 * 60_000;
    await getO11KitCatalog(f, () => t);
    expect(n).toBe(2);
    resetO11KitCatalogCache();
    await expect(getO11KitCatalog(async () => new Response("x", { status: 500 }))).rejects.toMatchObject({ status: 502 });
    await getO11KitCatalog(f, () => t);
    expect(n).toBe(3);
  });
});
