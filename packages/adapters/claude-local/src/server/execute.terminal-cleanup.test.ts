import { beforeEach, describe, expect, it, vi } from "vitest";

const { runAdapterExecutionTargetProcess } = vi.hoisted(() => ({
  runAdapterExecutionTargetProcess: vi.fn(),
}));

vi.mock("./acp.js", () => ({
  createClaudeAcpExecutor: () => vi.fn(),
  formatClaudeAcpFallbackMessage: (reason: string) => `${reason}\n`,
  resolveClaudeExecutionEngineForRun: async () => ({ engine: "cli", explicit: true }),
}));

vi.mock("@paperclipai/adapter-utils/execution-target", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/execution-target")>(
    "@paperclipai/adapter-utils/execution-target",
  );
  return {
    ...actual,
    ensureAdapterExecutionTargetCommandResolvable: vi.fn(async () => undefined),
    ensureAdapterExecutionTargetRuntimeCommandInstalled: vi.fn(async () => undefined),
    resolveAdapterExecutionTargetCommandForLogs: vi.fn(async () => "claude"),
    runAdapterExecutionTargetProcess,
  };
});

import { execute } from "./execute.js";

function stdoutWith(result: Record<string, unknown> | null) {
  const lines = [JSON.stringify({ type: "system", subtype: "init", session_id: "s1", model: "claude-sonnet" })];
  if (result) {
    lines.push(
      JSON.stringify({
        type: "result",
        session_id: "s1",
        usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
        ...result,
      }),
    );
  }
  return lines.join("\n");
}

function cleanup(terminalResultSeen = true) {
  return {
    kind: "terminal_result_cleanup",
    stopped: true,
    stopReason: "unmanaged_background_task_stopped",
    reason: "unmanaged background task stopped; no durable live path",
    terminalResultSeen,
    signal: "SIGTERM",
    forceKilled: false,
  };
}

function mockProc(over: Record<string, unknown>) {
  runAdapterExecutionTargetProcess.mockResolvedValue({
    exitCode: 143,
    signal: null,
    timedOut: false,
    stdout: "",
    stderr: "",
    pid: 1,
    startedAt: new Date().toISOString(),
    terminalResultCleanup: cleanup(),
    ...over,
  });
}

function ctx() {
  return {
    runId: "run-1",
    agent: { id: "a1", companyId: "c1", name: "Coder", adapterType: "claude_local", adapterConfig: {} },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    config: { engine: "cli" },
    context: {},
    onLog: vi.fn(async () => {}),
  };
}

describe("claude_local terminal-result cleanup exit code", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports exit 0 for a successful run stopped by terminal cleanup, keeping the original code", async () => {
    mockProc({ stdout: stdoutWith({ subtype: "success", is_error: false, result: "done" }) });
    const result = await execute(ctx() as never);
    expect(result.exitCode).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.errorMessage).toBeNull();
    expect(result.timedOut).toBe(false);
    expect(result.resultJson?.unmanagedBackgroundTask).toMatchObject({
      kind: "terminal_result_cleanup",
      originalExitCode: 143,
      originalSignal: null,
    });
  });

  it("stays failed when exit 143 has no success result", async () => {
    mockProc({ stdout: stdoutWith(null) });
    const result = await execute(ctx() as never);
    expect(result.exitCode).toBe(143);
    expect(result.errorMessage).toBeTruthy();
  });

  it("stays failed when the result has is_error true", async () => {
    mockProc({ stdout: stdoutWith({ subtype: "success", is_error: true, result: "boom" }) });
    const result = await execute(ctx() as never);
    expect(result.exitCode).toBe(143);
    expect(result.errorMessage).toBeTruthy();
    expect(
      (result.resultJson?.unmanagedBackgroundTask as Record<string, unknown>).originalExitCode,
    ).toBeUndefined();
  });

  it("does not rewrite the exit code when cleanup did not see a terminal result", async () => {
    mockProc({
      stdout: stdoutWith({ subtype: "success", is_error: false, result: "done" }),
      terminalResultCleanup: cleanup(false),
    });
    const result = await execute(ctx() as never);
    expect(result.exitCode).toBe(143);
  });

  it("still reports a real timeout as timedOut", async () => {
    mockProc({
      timedOut: true,
      exitCode: null,
      signal: "SIGTERM",
      stdout: stdoutWith({ subtype: "success", is_error: false, result: "done" }),
      terminalResultCleanup: null,
    });
    const result = await execute(ctx() as never);
    expect(result.timedOut).toBe(true);
    expect(result.errorCode).toBe("timeout");
  });
});
