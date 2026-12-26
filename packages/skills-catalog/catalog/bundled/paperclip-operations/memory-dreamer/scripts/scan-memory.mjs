#!/usr/bin/env node
// Read-only scan of one Claude Code memory directory.
// Prints a JSON report: notes, orphans (not linked from MEMORY.md), dangling
// index entries, broken [[wikilinks]], duplicate names, stale markers, and
// repo paths a note names that no longer exist. Never writes anything.
//
// Usage:
//   node scan-memory.mjs --memory-dir <dir> [--repo <dir>]
//   node scan-memory.mjs --cwd <agent cwd> [--claude-home <dir>] [--repo <dir>]

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INDEX_FILE = "MEMORY.md";
const STALE_MARKERS = [
  "stale",
  "superseded",
  "outdated",
  "deprecated",
  "obsolete",
  "no longer",
  "is dead",
  "was wrong",
  "turned out to be wrong",
];
const PATH_EXTENSIONS = /\.(?:[cm]?[jt]sx?|json|md|mdx|ya?ml|toml|sh|py|sql|css|html|env)$/i;

/** Claude Code stores project memory under ~/.claude/projects/<slug>/memory, slug = cwd with every non-alphanumeric char replaced by "-". */
export function memoryDirForCwd(cwd, claudeHome) {
  const home = claudeHome || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const slug = path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
  return path.join(home, "projects", slug, "memory");
}

export function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { fields: {}, body: markdown };
  const fields = {};
  let parent = null;
  for (const line of match[1].split(/\r?\n/)) {
    const nested = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
    if (nested && parent) {
      fields[`${parent}.${nested[1]}`] = unquote(nested[2]);
      continue;
    }
    const top = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!top) continue;
    const value = unquote(top[2]);
    parent = value === "" ? top[1] : null;
    if (value !== "") fields[top[1]] = value;
  }
  return { fields, body: markdown.slice(match[0].length) };
}

function unquote(value) {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2");
}

export function parseIndexLinks(indexMarkdown) {
  const links = [];
  const pattern = /\[[^\]]*\]\(([^)\s#]+)(?:#[^)]*)?\)/g;
  let match;
  while ((match = pattern.exec(indexMarkdown)) !== null) {
    const target = match[1];
    if (/^[a-z]+:\/\//i.test(target)) continue;
    links.push(path.posix.normalize(target.replace(/^\.\//, "")));
  }
  return [...new Set(links)];
}

export function extractWikilinks(markdown) {
  const out = new Set();
  const pattern = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) out.add(match[1].trim());
  return [...out];
}

/** Backticked tokens that look like file paths: a known extension, or a multi-segment dir ending in "/". Globs and placeholders are skipped. */
export function extractPathRefs(markdown) {
  const out = new Set();
  const pattern = /`([^`\s]+)`/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    let token = match[1].replace(/:\d+(?::\d+)?$/, "");
    if (/^[a-z]+:\/\//i.test(token) || token.startsWith("~") || /[$<>*?{}]/.test(token)) continue;
    if (token.startsWith("@")) continue; // npm scope
    if (!token.includes("/")) continue;
    const isDir = token.endsWith("/") && token.slice(0, -1).includes("/");
    if (!PATH_EXTENSIONS.test(token) && !isDir) continue;
    out.add(token);
  }
  return [...out];
}

/**
 * Relative refs are checked against the repo (skipped without one). Absolute refs are only checked when
 * their top-level directory exists on this host, so URL paths like `/api/openapi.json` are not flagged.
 */
export function isMissingPath(ref, repo) {
  if (path.isAbsolute(ref)) {
    const top = ref.split("/").filter(Boolean)[0];
    if (!top || !existsSync(`/${top}`)) return false;
    return !existsSync(ref);
  }
  if (!repo) return false;
  return !existsSync(path.join(repo, ref));
}

export function findStaleMarkers(markdown) {
  const lower = markdown.toLowerCase();
  return STALE_MARKERS.filter((marker) => new RegExp(`\\b${marker.replace(/ /g, "\\s+")}\\b`).test(lower));
}

export function scanMemoryDir(memoryDir, options = {}) {
  const repo = options.repo ? path.resolve(options.repo) : null;
  if (!existsSync(memoryDir) || !statSync(memoryDir).isDirectory()) {
    return { memoryDir, exists: false, notes: [], orphans: [], danglingIndexEntries: [], brokenWikilinks: [], duplicateNames: [], missingPaths: [] };
  }
  const indexPath = path.join(memoryDir, INDEX_FILE);
  const indexMarkdown = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
  const indexLinks = parseIndexLinks(indexMarkdown);
  const files = readdirSync(memoryDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== INDEX_FILE)
    .map((entry) => entry.name)
    .sort();

  const notes = files.map((file) => {
    const fullPath = path.join(memoryDir, file);
    const markdown = readFileSync(fullPath, "utf8");
    const { fields, body } = parseFrontmatter(markdown);
    const pathRefs = extractPathRefs(body);
    const missingPaths = pathRefs.filter((ref) => isMissingPath(ref, repo));
    return {
      file,
      name: fields.name ?? null,
      description: fields.description ?? null,
      type: fields["metadata.type"] ?? fields.type ?? null,
      indexed: indexLinks.includes(file),
      modifiedAt: statSync(fullPath).mtime.toISOString(),
      sizeBytes: Buffer.byteLength(markdown),
      wikilinks: extractWikilinks(body),
      staleMarkers: findStaleMarkers(body),
      pathRefs,
      missingPaths,
    };
  });

  const names = new Map();
  for (const note of notes) {
    const key = note.name ?? note.file.replace(/\.md$/, "");
    names.set(key, [...(names.get(key) ?? []), note.file]);
  }
  const knownSlugs = new Set(names.keys());

  return {
    memoryDir,
    exists: true,
    indexPresent: indexMarkdown.length > 0,
    noteCount: notes.length,
    notes,
    orphans: notes.filter((note) => !note.indexed).map((note) => note.file),
    danglingIndexEntries: indexLinks.filter((link) => !files.includes(link)),
    brokenWikilinks: notes.flatMap((note) =>
      note.wikilinks.filter((slug) => !knownSlugs.has(slug)).map((slug) => ({ file: note.file, slug })),
    ),
    duplicateNames: [...names.entries()]
      .filter(([, list]) => list.length > 1)
      .map(([name, list]) => ({ name, files: list })),
    missingPaths: notes.flatMap((note) => note.missingPaths.map((ref) => ({ file: note.file, path: ref }))),
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    args[key.slice(2)] = argv[i + 1];
    i += 1;
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const memoryDir = args["memory-dir"]
    ? path.resolve(args["memory-dir"])
    : args.cwd
      ? memoryDirForCwd(args.cwd, args["claude-home"])
      : null;
  if (!memoryDir) {
    console.error("Usage: scan-memory.mjs --memory-dir <dir> | --cwd <agent cwd> [--claude-home <dir>] [--repo <dir>]");
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify(scanMemoryDir(memoryDir, { repo: args.repo }), null, 2)}\n`);
}
