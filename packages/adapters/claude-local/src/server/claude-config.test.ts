import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseMcpServerAllowlist,
  prepareClaudeConfigSeed,
  prepareIsolatedClaudeConfigDir,
  readStudioClaudeMcpServers,
  resolveIsolatedClaudeConfigDir,
  writeAllowlistedClaudeMcpConfig,
} from "./claude-config.js";

describe("prepareClaudeConfigSeed", () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (!dir) continue;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  function createEnv(root: string, sourceDir: string): NodeJS.ProcessEnv {
    return {
      HOME: root,
      PAPERCLIP_HOME: path.join(root, "paperclip-home"),
      PAPERCLIP_INSTANCE_ID: "test-instance",
      CLAUDE_CONFIG_DIR: sourceDir,
    };
  }

  it("reuses the same snapshot path when the seeded files are unchanged", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-claude-config-seed-"));
    cleanupDirs.push(root);
    const sourceDir = path.join(root, "claude-source");
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, "settings.json"), JSON.stringify({
      theme: "light",
      permissions: { defaultMode: "bypassPermissions" },
    }), "utf8");
    await fs.writeFile(path.join(sourceDir, ".credentials.json"), JSON.stringify({ token: "local" }), "utf8");

    const onLog = vi.fn(async () => {});
    const env = createEnv(root, sourceDir);

    const first = await prepareClaudeConfigSeed(env, onLog, "company-1");
    const second = await prepareClaudeConfigSeed(env, onLog, "company-1");

    expect(first).toBe(second);
    await expect(fs.readFile(path.join(first, "settings.json"), "utf8"))
      .resolves.toBe(JSON.stringify({ theme: "light", permissions: { defaultMode: "default" } }));
    await expect(fs.access(path.join(first, ".credentials.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps an existing snapshot intact when the seeded files change", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-claude-config-race-"));
    cleanupDirs.push(root);
    const sourceDir = path.join(root, "claude-source");
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, "settings.json"), JSON.stringify({ theme: "light" }), "utf8");

    const onLog = vi.fn(async () => {});
    const env = createEnv(root, sourceDir);
    const first = await prepareClaudeConfigSeed(env, onLog, "company-1");

    await fs.writeFile(path.join(sourceDir, "settings.json"), JSON.stringify({ theme: "dark" }), "utf8");
    const second = await prepareClaudeConfigSeed(env, onLog, "company-1");

    expect(second).not.toBe(first);
    await expect(fs.readFile(path.join(first, "settings.json"), "utf8"))
      .resolves.toBe(JSON.stringify({ theme: "light", permissions: { defaultMode: "default" } }));
    await expect(fs.readFile(path.join(second, "settings.json"), "utf8"))
      .resolves.toBe(JSON.stringify({ theme: "dark", permissions: { defaultMode: "default" } }));
  });

  it("strips local-only settings from remote Claude config seeds", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-claude-config-boundary-"));
    cleanupDirs.push(root);
    const sourceDir = path.join(root, "claude-source");
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, "settings.json"), JSON.stringify({
      permissions: {
        defaultMode: "dontAsk",
        allow: ["Bash(op item *)"],
      },
      hooks: { PreToolUse: [{ matcher: "*" }] },
      mcpServers: { local: { command: "secret-local-server" } },
      permissionMode: "dontAsk",
      skipDangerousModePermissionPrompt: true,
    }), "utf8");
    await fs.writeFile(path.join(sourceDir, "settings.local.json"), JSON.stringify({
      permissions: { defaultMode: "bypassPermissions" },
    }), "utf8");
    await fs.writeFile(path.join(sourceDir, "credentials.json"), JSON.stringify({ token: "local" }), "utf8");
    await fs.writeFile(path.join(sourceDir, "CLAUDE.md"), "local instructions", "utf8");

    const onLog = vi.fn(async () => {});
    const env = createEnv(root, sourceDir);
    const seedDir = await prepareClaudeConfigSeed(env, onLog, "company-1");
    const remoteSettings = JSON.parse(await fs.readFile(path.join(seedDir, "settings.json"), "utf8"));

    expect(remoteSettings.permissions).toEqual({ defaultMode: "default" });
    expect(remoteSettings.hooks).toBeUndefined();
    expect(remoteSettings.mcpServers).toBeUndefined();
    expect(remoteSettings.permissionMode).toBeUndefined();
    expect(remoteSettings.skipDangerousModePermissionPrompt).toBeUndefined();
    await expect(fs.access(path.join(seedDir, "settings.local.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.access(path.join(seedDir, "credentials.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.readFile(path.join(seedDir, "CLAUDE.md"), "utf8"))
      .resolves.toBe("local instructions");
  });
});

describe("Studio MCP allowlist and isolated config dir", () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  async function studio() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-claude-studio-"));
    cleanupDirs.push(root);
    const sharedDir = path.join(root, ".claude");
    await fs.mkdir(path.join(sharedDir, "skills", "caveman"), { recursive: true });
    await fs.writeFile(path.join(sharedDir, "skills", "caveman", "SKILL.md"), "---\nname: caveman\n---\n");
    await fs.writeFile(path.join(sharedDir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw.test" } }));
    await fs.writeFile(path.join(sharedDir, "CLAUDE.md"), "studio rules");
    // 2.1.3xx state file wins over the legacy one for the same name.
    await fs.writeFile(path.join(sharedDir, ".config.json"), JSON.stringify({
      mcpServers: { "vector-memory": { command: "python3", args: ["vm.py"] }, github: { type: "http", url: "https://gh" } },
    }));
    await fs.writeFile(path.join(sharedDir, ".claude.json"), JSON.stringify({
      mcpServers: { "vector-memory": { command: "stale" }, "brave-search": { command: "npx" } },
    }));
    const env: NodeJS.ProcessEnv = {
      HOME: root,
      PAPERCLIP_HOME: path.join(root, "paperclip-home"),
      PAPERCLIP_INSTANCE_ID: "test-instance",
      CLAUDE_CONFIG_DIR: sharedDir,
    };
    return { root, sharedDir, env };
  }

  it("reads the Studio's MCP servers from both state files, newest file first", async () => {
    const { env } = await studio();
    const servers = await readStudioClaudeMcpServers(env);
    expect(Object.keys(servers).sort()).toEqual(["brave-search", "github", "vector-memory"]);
    expect(servers["vector-memory"]).toEqual({ command: "python3", args: ["vm.py"] });
  });

  it("writes only allowlisted servers and reports names that aren't registered", async () => {
    const { root, env } = await studio();
    expect(parseMcpServerAllowlist(["vector-memory", " brave-search ", "vector-memory", 3])).toEqual(["vector-memory", "brave-search"]);
    expect(parseMcpServerAllowlist(undefined)).toBeNull();

    const result = await writeAllowlistedClaudeMcpConfig({
      stateDir: path.join(root, "state"),
      runId: "run-1",
      allowlist: ["vector-memory", "brave-search", "firecrawl"],
      env,
    });
    const written = JSON.parse(await fs.readFile(result.path, "utf8"));
    expect(Object.keys(written.mcpServers).sort()).toEqual(["brave-search", "vector-memory"]);
    expect(written.mcpServers.github).toBeUndefined();
    expect(result.missing).toEqual(["firecrawl"]);
  });

  it("builds a per-company config dir with settings, CLAUDE.md and MCPs but no box-wide skills", async () => {
    const { env } = await studio();
    const dir = await prepareIsolatedClaudeConfigDir({ env, companyId: "company-1" });
    expect(dir).toBe(resolveIsolatedClaudeConfigDir(env, "company-1"));
    expect(JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).env.ANTHROPIC_BASE_URL).toBe("https://gw.test");
    expect(await fs.readFile(path.join(dir, "CLAUDE.md"), "utf8")).toBe("studio rules");
    await expect(fs.stat(path.join(dir, "skills"))).rejects.toThrow();
    const state = JSON.parse(await fs.readFile(path.join(dir, ".claude.json"), "utf8"));
    expect(Object.keys(state.mcpServers).sort()).toEqual(["brave-search", "github", "vector-memory"]);

    // The CLI later writes its own state; a re-prepare keeps it and refreshes MCPs.
    await fs.writeFile(path.join(dir, ".config.json"), JSON.stringify({ userID: "cli", projects: { "/w": {} } }));
    await prepareIsolatedClaudeConfigDir({ env, companyId: "company-1" });
    expect(JSON.parse(await fs.readFile(path.join(dir, ".config.json"), "utf8"))).toMatchObject({
      userID: "cli",
      projects: { "/w": {} },
      mcpServers: { github: { type: "http", url: "https://gh" } },
    });
  });
});
