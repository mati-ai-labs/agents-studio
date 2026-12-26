import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../catalog/bundled/paperclip-operations/memory-dreamer/scripts/scan-memory.mjs",
);

type ScanModule = {
  memoryDirForCwd: (cwd: string, claudeHome?: string) => string;
  parseFrontmatter: (markdown: string) => { fields: Record<string, string>; body: string };
  parseIndexLinks: (markdown: string) => string[];
  extractPathRefs: (markdown: string) => string[];
  isMissingPath: (ref: string, repo: string | null) => boolean;
  findStaleMarkers: (markdown: string) => string[];
  scanMemoryDir: (memoryDir: string, options?: { repo?: string }) => any;
};

let scan: ScanModule;
const tempDirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "memory-dreamer-"));
  tempDirs.push(dir);
  return dir;
}

function note(name: string, body: string, type = "project") {
  return `---\nname: ${name}\ndescription: ${name} description\nmetadata:\n  type: ${type}\n---\n\n${body}\n`;
}

beforeAll(async () => {
  scan = (await import(pathToFileURL(SCRIPT_PATH).href)) as ScanModule;
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("memory-dreamer scan-memory.mjs", () => {
  it("resolves the Claude Code memory dir from a cwd by replacing every non-alphanumeric char", () => {
    expect(scan.memoryDirForCwd("/home/ubuntu/.paperclip/projects/a_b/repo", "/claude")).toBe(
      "/claude/projects/-home-ubuntu--paperclip-projects-a-b-repo/memory",
    );
  });

  it("parses flat and nested frontmatter, and tolerates notes without frontmatter", () => {
    const parsed = scan.parseFrontmatter(note("token-expiry", "Body text."));
    expect(parsed.fields).toMatchObject({
      name: "token-expiry",
      description: "token-expiry description",
      "metadata.type": "project",
    });
    expect(parsed.body.trim()).toBe("Body text.");
    expect(scan.parseFrontmatter("# just a heading\n")).toEqual({ fields: {}, body: "# just a heading\n" });
  });

  it("reads relative index links and ignores external URLs and anchors", () => {
    expect(
      scan.parseIndexLinks(
        "- [A](a.md) — hook\n- [B](./b.md#top)\n- [Docs](https://example.com/x.md)\n- [A again](a.md)",
      ),
    ).toEqual(["a.md", "b.md"]);
  });

  it("extracts path-like backticked refs and skips globs, placeholders, URLs, scopes and bare words", () => {
    const refs = scan.extractPathRefs(
      [
        "See `server/src/index.ts:42` and `packages/db/` and `db/`.",
        "Not paths: `pnpm test`, `@types/node`, `src/*.ts`, `<dir>/x.md`, `$HOME/a.md`, `https://x.dev/a.md`, `~/notes.md`, `{a,b}/c.ts`.",
      ].join("\n"),
    );
    expect(refs.sort()).toEqual(["packages/db/", "server/src/index.ts"]);
  });

  it("checks relative refs against the repo and only checks absolute refs whose top-level dir exists", () => {
    const repo = tempDir();
    mkdirSync(path.join(repo, "src"));
    writeFileSync(path.join(repo, "src/kept.ts"), "");
    expect(scan.isMissingPath("src/kept.ts", repo)).toBe(false);
    expect(scan.isMissingPath("src/gone.ts", repo)).toBe(true);
    expect(scan.isMissingPath("src/gone.ts", null)).toBe(false);
    expect(scan.isMissingPath("/api/openapi.json", repo)).toBe(false);
    expect(scan.isMissingPath(path.join(repo, "src/gone.ts"), null)).toBe(true);
  });

  it("finds stale markers as whole words only", () => {
    expect(scan.findStaleMarkers("This recipe is superseded and no longer\nworks.")).toEqual(["superseded", "no longer"]);
    expect(scan.findStaleMarkers("Restale the cache; unwronged.")).toEqual([]);
  });

  it("reports orphans, dangling index entries, broken wikilinks, duplicates and missing paths", () => {
    const repo = tempDir();
    mkdirSync(path.join(repo, "server"));
    writeFileSync(path.join(repo, "server/app.ts"), "");
    const memoryDir = tempDir();
    writeFileSync(
      path.join(memoryDir, "MEMORY.md"),
      "- [Indexed](indexed.md) — hook\n- [Gone](gone.md) — removed file\n",
    );
    writeFileSync(path.join(memoryDir, "indexed.md"), note("indexed", "Uses `server/app.ts`. See [[orphan]] and [[missing-note]]."));
    writeFileSync(path.join(memoryDir, "orphan.md"), note("orphan", "Old recipe in `server/old.ts`, now superseded."));
    writeFileSync(path.join(memoryDir, "orphan-copy.md"), note("orphan", "Same fact again."));
    writeFileSync(path.join(memoryDir, "notes.txt"), "not a memory note");

    const report = scan.scanMemoryDir(memoryDir, { repo });

    expect(report).toMatchObject({
      exists: true,
      indexPresent: true,
      noteCount: 3,
      orphans: ["orphan-copy.md", "orphan.md"],
      danglingIndexEntries: ["gone.md"],
      brokenWikilinks: [{ file: "indexed.md", slug: "missing-note" }],
      duplicateNames: [{ name: "orphan", files: ["orphan-copy.md", "orphan.md"] }],
      missingPaths: [{ file: "orphan.md", path: "server/old.ts" }],
    });
    const orphan = report.notes.find((entry: { file: string }) => entry.file === "orphan.md");
    expect(orphan).toMatchObject({ indexed: false, type: "project", staleMarkers: ["superseded"] });
  });

  it("returns exists=false for a missing dir and never creates it", () => {
    const memoryDir = path.join(tempDir(), "nope", "memory");
    expect(scan.scanMemoryDir(memoryDir)).toMatchObject({ exists: false, notes: [], orphans: [] });
    expect(scan.scanMemoryDir(memoryDir).exists).toBe(false);
  });

  it("runs as a CLI from --cwd and prints JSON", () => {
    const claudeHome = tempDir();
    const cwd = "/work/repo";
    const memoryDir = path.join(claudeHome, "projects", "-work-repo", "memory");
    mkdirSync(memoryDir, { recursive: true });
    writeFileSync(path.join(memoryDir, "MEMORY.md"), "");
    writeFileSync(path.join(memoryDir, "a.md"), note("a", "fact"));

    const result = spawnSync(process.execPath, [SCRIPT_PATH, "--cwd", cwd, "--claude-home", claudeHome], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ memoryDir, exists: true, indexPresent: false, orphans: ["a.md"] });

    const usage = spawnSync(process.execPath, [SCRIPT_PATH], { encoding: "utf8" });
    expect(usage.status).toBe(2);
  });
});
