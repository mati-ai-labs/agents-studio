import type { O11KitCatalogEntry, O11KitSummary, O11KitWorkflow } from "@paperclipai/shared";
import { badRequest, HttpError, unprocessable } from "../errors.js";

/**
 * o11 kit import helpers. Everything here is pure or takes an injected fetch so it
 * can be unit-tested without network access.
 */

export const O11_KIT_HOST = "go.o11.ai";
export const O11_KIT_MAX_FILES = 50;
export const O11_KIT_MAX_TOTAL_BYTES = 1024 * 1024;
export const O11_KIT_MAX_MANIFEST_BYTES = 512 * 1024;

const KIT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PERMISSIVE_LICENSE_RE = /^(MIT|Apache-2\.0|BSD(-[A-Za-z0-9.-]+)?)$/i;

export type O11Fetch = (url: string, init?: { redirect?: "manual" }) => Promise<Response>;

export interface O11KitManifestFile {
  path: string;
  bytes: number;
  contentType?: string;
}

export interface O11KitManifest {
  slug: string;
  title: string;
  release: string | null;
  license: string | null;
  effects: string[];
  skills: string[];
  workflows: Array<{ id: string; skill: string; summary: string | null }>;
  files: O11KitManifestFile[];
}

/** Returns the kit slug for `https://go.o11.ai/kits/<slug>` URLs, null for any other source. */
export function parseO11KitSource(source: string): string | null {
  const trimmed = source.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== O11_KIT_HOST) return null;
  const match = /^\/kits\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  if (url.protocol !== "https:") {
    throw badRequest("o11 kits can only be imported over https://go.o11.ai");
  }
  if (url.port || url.username || url.password) {
    throw badRequest("Invalid o11 kit URL");
  }
  const slug = match[1]!.toLowerCase();
  if (!KIT_SLUG_RE.test(slug)) throw badRequest(`Invalid o11 kit slug "${match[1]}"`);
  return slug;
}

export function o11KitCanonicalUrl(slug: string) {
  return `https://${O11_KIT_HOST}/kits/${slug}`;
}

export function o11KitManifestUrl(slug: string) {
  return `https://${O11_KIT_HOST}/v1/kits/${slug}`;
}

export function o11KitRawUrl(slug: string, filePath: string) {
  return `https://${O11_KIT_HOST}/v1/kits/${slug}/raw/${filePath.split("/").map(encodeURIComponent).join("/")}`;
}

export function assertO11Host(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw badRequest("Invalid o11 URL");
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== O11_KIT_HOST || url.port) {
    throw badRequest(`Only https://${O11_KIT_HOST} is allowed for o11 kits`);
  }
}

function asStr(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isSafeRelativePath(p: string) {
  if (!p || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

export function parseO11KitManifest(raw: unknown, expectedSlug?: string): O11KitManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw badRequest("o11 kit manifest is not a JSON object");
  }
  const m = raw as Record<string, unknown>;
  // The JSON API at /v1/kits/<slug> does not send a format version (it lives in
  // kit.md frontmatter), so a missing `kit` means format 1. Reject only an explicit
  // different version.
  if (m.kit !== undefined && m.kit !== null && m.kit !== 1) {
    throw badRequest(
      `Unsupported o11 kit manifest version (${JSON.stringify(m.kit ?? null)}); only kit format 1 is supported`,
    );
  }
  const slug = asStr(m.slug);
  if (!slug || !KIT_SLUG_RE.test(slug)) throw badRequest("o11 kit manifest is missing a valid slug");
  if (expectedSlug && slug !== expectedSlug) {
    throw badRequest(`o11 kit manifest slug "${slug}" does not match requested kit "${expectedSlug}"`);
  }
  const skills = Array.isArray(m.skills) ? m.skills.map(asStr).filter((s): s is string => !!s) : [];
  if (skills.length === 0) throw badRequest("o11 kit manifest lists no skills");
  for (const name of skills) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw badRequest(`Invalid skill name "${name}" in kit manifest`);
  }
  const files: O11KitManifestFile[] = [];
  for (const entry of Array.isArray(m.files) ? m.files : []) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const p = asStr(e.path);
    if (!p || !isSafeRelativePath(p)) continue;
    const bytes = typeof e.bytes === "number" && Number.isFinite(e.bytes) && e.bytes >= 0 ? e.bytes : 0;
    files.push({ path: p, bytes, ...(asStr(e.contentType) ? { contentType: asStr(e.contentType)! } : {}) });
  }
  const uses = m.uses && typeof m.uses === "object" ? (m.uses as Record<string, unknown>) : {};
  const effects = Array.isArray(uses.effects) ? uses.effects.map(asStr).filter((s): s is string => !!s) : [];
  const workflows: O11KitManifest["workflows"] = [];
  for (const entry of Array.isArray(m.workflows) ? m.workflows : []) {
    if (!entry || typeof entry !== "object") continue;
    const w = entry as Record<string, unknown>;
    const id = asStr(w.id);
    const skill = asStr(w.skill);
    if (!id || !skill) continue;
    workflows.push({ id, skill, summary: asStr(w.summary) });
  }
  return {
    slug,
    title: asStr(m.title) ?? slug,
    release: asStr(m.release),
    license: asStr(m.license),
    effects,
    skills,
    workflows,
    files,
  };
}

/** Files that belong to the kit's skills: `skills/<name>/...` for each listed skill. */
export function selectKitSkillFiles(manifest: O11KitManifest): O11KitManifestFile[] {
  const names = new Set(manifest.skills);
  const selected = manifest.files.filter((file) => {
    const parts = file.path.split("/");
    if (parts.length < 3 || parts[0] !== "skills") return false;
    if (!names.has(parts[1]!)) return false;
    // Skip binary assets; skill files are text.
    if (file.contentType && !/^(text\/|application\/(json|yaml|x-yaml))/i.test(file.contentType)) return false;
    return true;
  });
  for (const name of manifest.skills) {
    if (!selected.some((f) => f.path === `skills/${name}/SKILL.md`)) {
      throw badRequest(`o11 kit manifest lists skill "${name}" but has no skills/${name}/SKILL.md`);
    }
  }
  return selected;
}

export function assertKitSizeCaps(files: O11KitManifestFile[]) {
  if (files.length > O11_KIT_MAX_FILES) {
    throw unprocessable(`o11 kit has ${files.length} skill files; the limit is ${O11_KIT_MAX_FILES}`, {
      reason: "kit_too_many_files",
    });
  }
  const total = files.reduce((sum, f) => sum + f.bytes, 0);
  if (total > O11_KIT_MAX_TOTAL_BYTES) {
    throw unprocessable(`o11 kit skill files total ${total} bytes; the limit is ${O11_KIT_MAX_TOTAL_BYTES}`, {
      reason: "kit_too_large",
    });
  }
}

export function isPermissiveLicense(license: string | null) {
  return !!license && PERMISSIVE_LICENSE_RE.test(license.trim());
}

export function assertKitLicenseAllowed(license: string | null, allowProprietary: boolean | undefined) {
  if (isPermissiveLicense(license) || allowProprietary) return;
  throw unprocessable(
    `This o11 kit is licensed ${license ? `"${license}"` : "with no declared license"}, not MIT/Apache-2.0/BSD. Confirm to import it anyway.`,
    { reason: "kit_license_not_permissive", license },
  );
}

// ---------------------------------------------------------------------------
// kit.md workflows + schedule -> cron
// ---------------------------------------------------------------------------

export type KitSchedule = {
  days?: string;
  at?: string;
  every_minutes?: number;
  from?: string;
  to?: string;
  offset?: number;
};

function stripQuotes(value: string) {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const ch of input) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "{" || ch === "[") {
      depth++;
      current += ch;
    } else if (ch === "}" || ch === "]") {
      depth--;
      current += ch;
    } else if (ch === sep && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function parseScalar(raw: string): string | number {
  const v = stripQuotes(raw);
  if (!/^["']/.test(raw.trim()) && /^-?\d+$/.test(v)) return Number(v);
  return v;
}

function parseFlowMap(raw: string): Record<string, string | number> {
  const inner = raw.trim().replace(/^\{/, "").replace(/\}$/, "");
  const out: Record<string, string | number> = {};
  for (const part of splitTopLevel(inner, ",")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = parseScalar(part.slice(idx + 1));
  }
  return out;
}

function toSchedule(record: Record<string, string | number>): KitSchedule {
  const s: KitSchedule = {};
  if (typeof record.days === "string") s.days = record.days;
  else if (typeof record.days === "number") s.days = String(record.days);
  if (record.at !== undefined) s.at = String(record.at);
  if (typeof record.every_minutes === "number") s.every_minutes = record.every_minutes;
  if (record.from !== undefined) s.from = String(record.from);
  if (record.to !== undefined) s.to = String(record.to);
  if (typeof record.offset === "number") s.offset = record.offset;
  return s;
}

export interface KitMdWorkflow {
  id: string;
  skill: string | null;
  summary: string | null;
  schedules: KitSchedule[];
}

function extractFrontmatter(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return "";
  const end = normalized.indexOf("\n---", 4);
  return end < 0 ? "" : normalized.slice(4, end);
}

/** Parses the `workflows:` block (ids, skills, schedules) of a kit.md frontmatter. */
export function parseKitMdWorkflows(kitMd: string): KitMdWorkflow[] {
  const lines = extractFrontmatter(kitMd).split("\n");
  const start = lines.findIndex((l) => /^workflows:\s*$/.test(l));
  if (start < 0) return [];
  const block: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line) && !line.startsWith("- ")) break;
    block.push(line);
  }

  const workflows: KitMdWorkflow[] = [];
  let current: KitMdWorkflow | null = null;
  let workflowIndent = 0;
  let inSchedule = false;
  let scheduleItem: Record<string, string | number> | null = null;
  const flushItem = () => {
    if (scheduleItem && current) current.schedules.push(toSchedule(scheduleItem));
    scheduleItem = null;
  };

  for (const line of block) {
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;
    const workflowItem = /^-\s+(\w+):\s*(.*)$/.exec(trimmed);
    // A workflow item starts with "- id:" at the shallowest indent.
    if (workflowItem && workflowItem[1] === "id" && (!current || indent <= workflowIndent)) {
      flushItem();
      workflowIndent = indent;
      current = { id: stripQuotes(workflowItem[2]!), skill: null, summary: null, schedules: [] };
      workflows.push(current);
      inSchedule = false;
      continue;
    }
    if (!current) continue;

    if (inSchedule && trimmed.startsWith("-")) {
      flushItem();
      const rest = trimmed.slice(1).trim();
      if (rest.startsWith("{")) {
        current.schedules.push(toSchedule(parseFlowMap(rest)));
      } else {
        scheduleItem = {};
        const kv = /^(\w+):\s*(.*)$/.exec(rest);
        if (kv) scheduleItem[kv[1]!] = parseScalar(kv[2]!);
      }
      continue;
    }
    const kv = /^(\w+):\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const [, key, value] = kv as unknown as [string, string, string];
    if (inSchedule && scheduleItem && indent > workflowIndent + 2 && key !== "schedule") {
      scheduleItem[key] = parseScalar(value);
      continue;
    }
    if (key === "schedule") {
      flushItem();
      inSchedule = true;
      const v = value.trim();
      if (v.startsWith("{")) {
        current.schedules.push(toSchedule(parseFlowMap(v)));
        inSchedule = false;
      }
      continue;
    }
    flushItem();
    inSchedule = false;
    if (key === "skill") current.skill = stripQuotes(value);
    else if (key === "summary") current.summary = stripQuotes(value);
  }
  flushItem();
  return workflows;
}
const DAY_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function daysToCronField(days: string | undefined): string {
  const v = (days ?? "daily").trim().toLowerCase();
  if (v === "weekdays") return "1-5";
  if (v === "weekends") return "0,6";
  if (v === "daily" || v === "everyday" || v === "every day" || v === "*") return "*";
  const names = v.split(/[\s,]+/).filter(Boolean);
  const nums = names.map((n) => DAY_NAMES[n.slice(0, 3)]);
  if (nums.length > 0 && nums.every((n) => n !== undefined)) {
    return Array.from(new Set(nums as number[])).sort((a, b) => a - b).join(",");
  }
  throw unprocessable(`Unsupported schedule days "${days}" in kit workflow`);
}

function parseHm(value: string | undefined, fallback: [number, number]): [number, number] {
  if (!value) return fallback;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw unprocessable(`Unsupported time "${value}" in kit schedule`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw unprocessable(`Unsupported time "${value}" in kit schedule`);
  return [h, min];
}

/** Converts one kit schedule window to a 5-field cron expression. */
export function scheduleToCron(schedule: KitSchedule): string {
  const dow = daysToCronField(schedule.days);
  if (schedule.every_minutes === undefined) {
    const [h, min] = parseHm(schedule.at, [0, 0]);
    return `${min} ${h === 24 ? 0 : h} * * ${dow}`;
  }
  const every = schedule.every_minutes;
  if (!Number.isInteger(every) || every < 1) throw unprocessable("Kit schedule every_minutes must be a positive integer");
  const [fromH] = parseHm(schedule.from, [0, 0]);
  const [toH, toM] = parseHm(schedule.to, [24, 0]);
  const lastHour = toM === 0 ? toH - 1 : toH;
  if (lastHour < fromH) throw unprocessable("Kit schedule window ends before it starts");
  const offset = ((schedule.offset ?? 0) % 60 + 60) % 60;
  const hours = fromH === 0 && lastHour >= 23 ? "*" : lastHour === fromH ? String(fromH) : `${fromH}-${lastHour}`;
  if (every >= 60) {
    if (every % 60 !== 0) throw unprocessable("Kit schedule every_minutes above 60 must be a whole number of hours");
    const step = every / 60;
    if (step === 1) return `${offset} ${hours} * * ${dow}`;
    const hourList: number[] = [];
    for (let h = fromH; h <= lastHour; h += step) hourList.push(h);
    return `${offset} ${hourList.join(",")} * * ${dow}`;
  }
  if (60 % every !== 0) {
    // Cron cannot express non-divisor intervals exactly; run on the closest even grid.
    return `*/${every} ${hours} * * ${dow}`;
  }
  const minutes: number[] = [];
  for (let m = offset % every; m < 60; m += every) minutes.push(m);
  return `${minutes.join(",")} ${hours} * * ${dow}`;
}

export function buildKitSummary(manifest: O11KitManifest, kitMd: string | null): O11KitSummary {
  const mdWorkflows = kitMd ? parseKitMdWorkflows(kitMd) : [];
  const byId = new Map(mdWorkflows.map((w) => [w.id, w]));
  const manifestIds = new Set(manifest.workflows.map((w) => w.id));
  const workflows: O11KitWorkflow[] = manifest.workflows.map((w) => ({
    id: w.id,
    skill: w.skill,
    summary: w.summary ?? byId.get(w.id)?.summary ?? null,
    cron: (byId.get(w.id)?.schedules ?? []).map(scheduleToCron),
  }));
  for (const w of mdWorkflows) {
    if (manifestIds.has(w.id) || !w.skill) continue;
    workflows.push({ id: w.id, skill: w.skill, summary: w.summary, cron: w.schedules.map(scheduleToCron) });
  }
  return {
    slug: manifest.slug,
    title: manifest.title,
    release: manifest.release,
    license: manifest.license,
    effects: manifest.effects,
    skills: manifest.skills,
    workflows,
  };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

async function readLimitedText(response: Response, limit: number, label: string): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limit) throw unprocessable(`${label} is larger than ${limit} bytes`, { reason: "kit_too_large" });
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > limit) {
    throw unprocessable(`${label} is larger than ${limit} bytes`, { reason: "kit_too_large" });
  }
  return text;
}

async function o11Get(fetchImpl: O11Fetch, url: string): Promise<Response> {
  assertO11Host(url);
  const response = await fetchImpl(url, { redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    throw unprocessable(`o11 returned a redirect for ${url}; redirects are not followed`, { reason: "kit_redirect" });
  }
  if (response.status >= 500) {
    throw new HttpError(502, `o11 is unavailable (${response.status}) for ${url}`, { reason: "kit_upstream_error" });
  }
  if (!response.ok) {
    throw unprocessable(`Failed to fetch ${url}: ${response.status}`);
  }
  return response;
}

export async function fetchKitManifest(slug: string, fetchImpl: O11Fetch): Promise<O11KitManifest> {
  const response = await o11Get(fetchImpl, o11KitManifestUrl(slug));
  const text = await readLimitedText(response, O11_KIT_MAX_MANIFEST_BYTES, "o11 kit manifest");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw badRequest("o11 kit manifest is not valid JSON");
  }
  return parseO11KitManifest(json, slug);
}

export interface LoadedO11Kit {
  summary: O11KitSummary;
  /** Skill files keyed by their path inside the kit, e.g. `skills/ostack-setup/SKILL.md`. */
  files: Record<string, string>;
  fileCount: number;
}

/** Reads manifest + kit.md only (no skill files). Applies the license gate and size caps. */
export async function previewO11Kit(
  slug: string,
  options: { fetch: O11Fetch; allowProprietary?: boolean },
): Promise<{ summary: O11KitSummary; manifest: O11KitManifest; skillFiles: O11KitManifestFile[] }> {
  const manifest = await fetchKitManifest(slug, options.fetch);
  assertKitLicenseAllowed(manifest.license, options.allowProprietary);
  const skillFiles = selectKitSkillFiles(manifest);
  assertKitSizeCaps(skillFiles);
  let kitMd: string | null = null;
  if (manifest.files.some((f) => f.path === "kit.md")) {
    const response = await o11Get(options.fetch, o11KitRawUrl(slug, "kit.md"));
    kitMd = await readLimitedText(response, 128 * 1024, "kit.md");
  }
  return { summary: buildKitSummary(manifest, kitMd), manifest, skillFiles };
}

export async function loadO11Kit(
  slug: string,
  options: { fetch: O11Fetch; allowProprietary?: boolean },
): Promise<LoadedO11Kit> {
  const { summary, skillFiles } = await previewO11Kit(slug, options);
  const files: Record<string, string> = {};
  let total = 0;
  for (const file of skillFiles) {
    const response = await o11Get(options.fetch, o11KitRawUrl(slug, file.path));
    const text = await readLimitedText(response, O11_KIT_MAX_TOTAL_BYTES, file.path);
    total += Buffer.byteLength(text, "utf8");
    if (total > O11_KIT_MAX_TOTAL_BYTES) {
      throw unprocessable(`o11 kit skill files exceed ${O11_KIT_MAX_TOTAL_BYTES} bytes`, { reason: "kit_too_large" });
    }
    files[file.path] = text;
  }
  return { summary, files, fileCount: skillFiles.length };
}

// ---------------------------------------------------------------------------
// Catalogue (GET https://go.o11.ai/v1/kits)
// ---------------------------------------------------------------------------

const O11_CATALOG_MAX_BYTES = 2 * 1024 * 1024;
export const O11_CATALOG_TTL_MS = 5 * 60 * 1000;

export function o11KitCatalogUrl() {
  return `https://${O11_KIT_HOST}/v1/kits`;
}

/** Parses the `/v1/kits` list, dropping malformed entries instead of failing the list. */
export function parseO11KitCatalog(raw: unknown): O11KitCatalogEntry[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { kits?: unknown }).kits)) {
    throw new HttpError(502, "o11 returned an unexpected catalogue response", { reason: "kit_upstream_error" });
  }
  const out: O11KitCatalogEntry[] = [];
  for (const entry of (raw as { kits: unknown[] }).kits) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const k = entry as Record<string, unknown>;
    const slug = asStr(k.slug);
    const title = asStr(k.title);
    if (!slug || !title || !KIT_SLUG_RE.test(slug)) continue;
    const seller = k.seller && typeof k.seller === "object" ? (k.seller as Record<string, unknown>) : {};
    out.push({
      slug,
      url: o11KitCanonicalUrl(slug),
      title,
      summary: asStr(k.summary),
      license: asStr(k.license),
      release: asStr(k.release),
      sellerName: asStr(seller.name),
      skillCount: Array.isArray(k.skills) ? k.skills.filter((s) => asStr(s)).length : 0,
      workflowCount: Array.isArray(k.workflows) ? k.workflows.filter((w) => w && typeof w === "object").length : 0,
    });
  }
  return out;
}

export async function fetchO11KitCatalog(fetchImpl: O11Fetch): Promise<O11KitCatalogEntry[]> {
  const response = await o11Get(fetchImpl, o11KitCatalogUrl());
  const text = await readLimitedText(response, O11_CATALOG_MAX_BYTES, "o11 kit catalogue");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(502, "o11 returned an invalid catalogue response", { reason: "kit_upstream_error" });
  }
  return parseO11KitCatalog(json);
}

let catalogCache: { at: number; kits: O11KitCatalogEntry[] } | null = null;

export function resetO11KitCatalogCache() {
  catalogCache = null;
}

/** Cached for 5 minutes in memory. Failures are not cached. */
export async function getO11KitCatalog(
  fetchImpl: O11Fetch,
  now: () => number = Date.now,
): Promise<O11KitCatalogEntry[]> {
  if (catalogCache && now() - catalogCache.at < O11_CATALOG_TTL_MS) return catalogCache.kits;
  const kits = await fetchO11KitCatalog(fetchImpl);
  catalogCache = { at: now(), kits };
  return kits;
}
