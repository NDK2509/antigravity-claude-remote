import { type ChildProcess, execFile, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import type {
  BufferedEvent,
  PermissionMode,
  PollEventsResult,
  SendPromptResult,
  SessionStatus,
  SessionSummary,
  StopSessionResult,
} from "../types.js";
import { MAX_TOOL_OUTPUT_CHARS, summarizeUnknown, truncateString } from "../utils/strings.js";

const defaultExecFile = promisify(execFile);

export const MAX_RING_BUFFER_EVENTS = 2000;
const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const INIT_GRACE_WAIT_MS = 1500;
const STOP_SIGINT_GRACE_MS = 3000;

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["pipe", "pipe", "pipe"]; env?: NodeJS.ProcessEnv },
) => ChildProcess;

export type StopExecRunner = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

export interface ClaudeProcessManagerOptions {
  spawnFn?: SpawnFn;
  execRunner?: StopExecRunner;
  cwdResolver?: (sessionId: string) => Promise<string | undefined>;
  defaultWaitTimeoutMs?: number;
  stopGraceMs?: number;
}

interface PendingTurnWaiter {
  resolve: (result: SendPromptResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  forkedFrom?: string;
}

interface ManagedProcessRecord {
  sessionId: string;
  cwd: string;
  name: string;
  permissionMode: PermissionMode;
  model?: string;
  startedAt: number;
  status: SessionStatus;
  waitingFor?: string;
  child: ChildProcess | null;
  events: BufferedEvent[];
  nextCursor: number;
  stdoutRemainder: string;
  stderrLines: string[];
  forkedFrom?: string;
  pendingWaiter?: PendingTurnWaiter;
  initWaiters: Array<(realSessionId: string) => void>;
  exited: boolean;
}

const MODEL_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

function normalizeModel(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "default") {
    return undefined;
  }
  if (!MODEL_ID_REGEX.test(trimmed)) {
    throw new Error(`Invalid Claude model identifier: ${raw}`);
  }
  return trimmed;
}

function validateCwd(rawCwd: string): string {
  if (!rawCwd || !rawCwd.trim()) {
    throw new Error("Working directory (cwd) is required.");
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(rawCwd);
  } catch {
    throw new Error(`Working directory does not exist: ${rawCwd}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Working directory is not a directory: ${resolved}`);
  }
  return resolved;
}

/**
 * Manages headless `claude -p --input-format stream-json --output-format stream-json`
 * child processes, NDJSON I/O, and bounded per-session event ring buffers.
 */
export class ClaudeProcessManager {
  private readonly spawnFn: SpawnFn;
  private readonly execRunner: StopExecRunner;
  private readonly cwdResolver?: (sessionId: string) => Promise<string | undefined>;
  private readonly defaultWaitTimeoutMs: number;
  private readonly stopGraceMs: number;

  private readonly records = new Map<string, ManagedProcessRecord>();
  private readonly aliases = new Map<string, string>();

  constructor(options: ClaudeProcessManagerOptions = {}) {
    this.spawnFn =
      options.spawnFn ??
      ((cmd, args, opts) =>
        spawn(cmd, args, {
          cwd: opts.cwd,
          stdio: opts.stdio,
          env: opts.env,
        }));
    this.execRunner =
      options.execRunner ??
      (async (cmd, args, timeoutMs) => {
        const res = await defaultExecFile(cmd, args, { timeout: timeoutMs });
        return { stdout: res.stdout, stderr: res.stderr };
      });
    this.cwdResolver = options.cwdResolver;
    this.defaultWaitTimeoutMs = options.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    this.stopGraceMs = options.stopGraceMs ?? STOP_SIGINT_GRACE_MS;
  }

  resolveSessionId(sessionId: string): string {
    let current = sessionId;
    const seen = new Set<string>();
    while (this.aliases.has(current) && !seen.has(current)) {
      seen.add(current);
      current = this.aliases.get(current)!;
    }
    return current;
  }

  getManagedSessions(): SessionSummary[] {
    const out: SessionSummary[] = [];
    for (const record of this.records.values()) {
      out.push({
        sessionId: record.sessionId,
        name: record.name,
        cwd: record.cwd,
        status: record.status,
        waitingFor: record.waitingFor,
        kind: "managed",
        model: record.model,
        startedAt: record.startedAt,
        pid: record.child?.pid,
        transcriptExists: false,
      });
    }
    return out;
  }

  async sendPrompt(params: {
    prompt: string;
    sessionId?: string;
    cwd?: string;
    forkSession?: boolean;
    permissionMode?: PermissionMode;
    model?: string;
    waitForCompletion?: boolean;
    timeoutMs?: number;
  }): Promise<SendPromptResult> {
    const prompt = params.prompt;
    if (!prompt || !prompt.trim()) {
      throw new Error("Prompt must not be empty.");
    }

    const permissionMode: PermissionMode = params.permissionMode ?? "acceptEdits";
    const model = normalizeModel(params.model);
    const forkSession = Boolean(params.forkSession && params.sessionId);
    const waitForCompletion = params.waitForCompletion ?? false;

    const requestedId = params.sessionId ? this.resolveSessionId(params.sessionId) : undefined;
    let record: ManagedProcessRecord | undefined;

    if (requestedId && !forkSession) {
      const existing = this.records.get(requestedId);
      if (existing && !existing.exited && existing.child && existing.child.stdin?.writable) {
        if (existing.permissionMode === permissionMode && existing.model === model) {
          record = existing;
        } else {
          // Permission mode or model changed: gracefully stop existing idle process and resume with new flags
          await this.stopManagedRecord(existing);
        }
      }
    }

    if (!record) {
      let rawCwd = params.cwd;
      if (!rawCwd && requestedId) {
        rawCwd = this.records.get(requestedId)?.cwd ?? (await this.cwdResolver?.(requestedId));
      }
      if (!rawCwd) {
        throw new Error(
          requestedId
            ? `Could not determine working directory (cwd) for session ${requestedId}; please pass cwd explicitly.`
            : "cwd is required when starting a new Claude session.",
        );
      }

      const validatedCwd = validateCwd(rawCwd);
      const isNewOrForked = !requestedId || forkSession;
      const initialKey = isNewOrForked ? `pending-${crypto.randomUUID()}` : requestedId;

      record = this.spawnProcess({
        initialKey,
        resumeSessionId: requestedId,
        forkSession,
        cwd: validatedCwd,
        permissionMode,
        model,
      });
    }

    if (record.pendingWaiter) {
      throw new Error(`Session ${record.sessionId} already has a turn in progress.`);
    }

    const startCursor = record.nextCursor;
    record.status = "running";
    record.waitingFor = undefined;

    this.pushEvent(record, {
      type: "user_prompt",
      textDelta: truncateString(prompt, MAX_TOOL_OUTPUT_CHARS).text,
    });

    const ndjsonLine = JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: prompt,
      },
    });

    if (!record.child?.stdin?.writable) {
      throw new Error(`Claude process stdin is not writable for session ${record.sessionId}.`);
    }
    record.child.stdin.write(ndjsonLine + "\n");

    if (!waitForCompletion) {
      // If starting a brand-new or forked session, briefly await `system/init` so we can return the real session_id
      if (record.sessionId.startsWith("pending-")) {
        await this.waitForRealSessionId(record, INIT_GRACE_WAIT_MS);
      }
      return {
        sessionId: record.sessionId,
        status: record.status,
        cursor: startCursor,
        model: record.model,
        forkedFrom: record.forkedFrom,
      };
    }

    const timeoutMs = params.timeoutMs ?? this.defaultWaitTimeoutMs;
    return await new Promise<SendPromptResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (record && record.pendingWaiter?.timer === timer) {
          record.pendingWaiter = undefined;
        }
        reject(
          new Error(
            `Timed out waiting for Claude turn completion after ${timeoutMs}ms (sessionId=${record?.sessionId})`,
          ),
        );
      }, timeoutMs);

      record!.pendingWaiter = {
        resolve,
        reject,
        timer,
        forkedFrom: record!.forkedFrom,
      };
    });
  }

  pollEvents(sessionId: string, cursor: number = 0): PollEventsResult {
    const resolvedId = this.resolveSessionId(sessionId);
    const record = this.records.get(resolvedId);
    if (!record) {
      return {
        sessionId: resolvedId,
        events: [],
        nextCursor: cursor,
        status: "stopped",
        managed: false,
      };
    }

    const events = record.events.filter((ev) => ev.cursor > cursor);
    return {
      sessionId: record.sessionId,
      events,
      nextCursor: record.nextCursor,
      status: record.status,
      waitingFor: record.waitingFor,
      managed: true,
    };
  }

  async stopSession(sessionId: string): Promise<StopSessionResult> {
    const resolvedId = this.resolveSessionId(sessionId);
    const record = this.records.get(resolvedId);

    if (record && !record.exited && record.child) {
      const method = await this.stopManagedRecord(record);
      return {
        sessionId: record.sessionId,
        stopped: true,
        method,
        status: record.status,
        message: `Stopped managed session ${record.sessionId} via ${method}.`,
      };
    }

    // Fallback: attempt `claude stop <sessionId>` for external `--bg` sessions
    try {
      await this.execRunner("claude", ["stop", resolvedId], 5000);
      if (record) {
        record.status = "stopped";
      }
      return {
        sessionId: resolvedId,
        stopped: true,
        method: "claude_stop",
        status: "stopped",
        message: `Stopped background session ${resolvedId} via 'claude stop'.`,
      };
    } catch {
      return {
        sessionId: resolvedId,
        stopped: false,
        method: "not_running",
        status: record?.status ?? "stopped",
        message: `Session ${resolvedId} has no active managed or background process to stop.`,
      };
    }
  }

  async shutdown(): Promise<void> {
    const active: ManagedProcessRecord[] = [];
    for (const record of this.records.values()) {
      if (!record.exited && record.child) {
        active.push(record);
      }
    }
    await Promise.all(active.map((rec) => this.stopManagedRecord(rec)));
  }

  private spawnProcess(opts: {
    initialKey: string;
    resumeSessionId?: string;
    forkSession: boolean;
    cwd: string;
    permissionMode: PermissionMode;
    model?: string;
  }): ManagedProcessRecord {
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      opts.permissionMode,
    ];

    if (opts.model) {
      args.push("--model", opts.model);
    }

    if (opts.resumeSessionId) {
      args.push("--resume", opts.resumeSessionId);
      if (opts.forkSession) {
        args.push("--fork-session");
      }
    }

    const child = this.spawnFn("claude", args, {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    const record: ManagedProcessRecord = {
      sessionId: opts.initialKey,
      cwd: opts.cwd,
      name: path.basename(opts.cwd) || opts.initialKey.slice(0, 8),
      permissionMode: opts.permissionMode,
      model: opts.model,
      startedAt: Date.now(),
      status: "running",
      child,
      events: [],
      nextCursor: 0,
      stdoutRemainder: "",
      stderrLines: [],
      forkedFrom: opts.forkSession ? opts.resumeSessionId : undefined,
      initWaiters: [],
      exited: false,
    };

    this.records.set(opts.initialKey, record);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      this.handleStdoutChunk(record, chunk.toString());
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString().trim();
      if (!text) return;
      for (const line of text.split("\n")) {
        record.stderrLines.push(line);
        if (record.stderrLines.length > 50) {
          record.stderrLines.shift();
        }
      }
    });

    child.on("error", (err) => {
      record.exited = true;
      record.status = "error";
      record.waitingFor = err.message;
      this.pushEvent(record, {
        type: "error",
        result: {
          resultText: err.message,
          isError: true,
        },
      });
      if (record.pendingWaiter) {
        clearTimeout(record.pendingWaiter.timer);
        const waiter = record.pendingWaiter;
        record.pendingWaiter = undefined;
        waiter.reject(err);
      }
    });

    child.on("close", (code, signal) => {
      if (record.stdoutRemainder.trim()) {
        this.processNdjsonLine(record, record.stdoutRemainder.trim());
        record.stdoutRemainder = "";
      }
      record.exited = true;
      const wasError = code !== 0 && signal !== "SIGINT" && signal !== "SIGTERM";
      if (record.status === "running") {
        record.status = wasError ? "error" : "stopped";
      } else if (record.status !== "error") {
        record.status = "stopped";
      }

      this.pushEvent(record, {
        type: "process_exit",
        subtype: signal ? `signal:${signal}` : `code:${code ?? 0}`,
      });

      if (record.pendingWaiter) {
        clearTimeout(record.pendingWaiter.timer);
        const waiter = record.pendingWaiter;
        record.pendingWaiter = undefined;
        const stderrTail = record.stderrLines.slice(-5).join("\n");
        waiter.reject(
          new Error(
            `Claude process exited unexpectedly (code=${code}, signal=${signal})${stderrTail ? `: ${stderrTail}` : ""}`,
          ),
        );
      }
    });

    return record;
  }

  private waitForRealSessionId(record: ManagedProcessRecord, timeoutMs: number): Promise<string> {
    if (!record.sessionId.startsWith("pending-") || record.exited) {
      return Promise.resolve(record.sessionId);
    }
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        resolve(record.sessionId);
      }, timeoutMs);
      record.initWaiters.push((realId) => {
        clearTimeout(timer);
        resolve(realId);
      });
    });
  }

  private promoteSessionId(record: ManagedProcessRecord, realSessionId: string): void {
    if (!realSessionId || realSessionId === record.sessionId) return;
    if (record.sessionId.startsWith("pending-")) {
      const oldKey = record.sessionId;
      this.records.delete(oldKey);
      this.aliases.set(oldKey, realSessionId);
      record.sessionId = realSessionId;
      this.records.set(realSessionId, record);

      const waiters = record.initWaiters.splice(0, record.initWaiters.length);
      for (const resolve of waiters) {
        resolve(realSessionId);
      }
    }
  }

  private handleStdoutChunk(record: ManagedProcessRecord, text: string): void {
    const combined = record.stdoutRemainder + text;
    const lines = combined.split("\n");
    record.stdoutRemainder = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) {
        this.processNdjsonLine(record, trimmed);
      }
    }
  }

  private processNdjsonLine(record: ManagedProcessRecord, line: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const realSessionId = typeof parsed.session_id === "string" ? parsed.session_id : undefined;
    if (realSessionId) {
      this.promoteSessionId(record, realSessionId);
    }

    const type = typeof parsed.type === "string" ? parsed.type : "unknown";
    const subtype = typeof parsed.subtype === "string" ? parsed.subtype : undefined;

    if (type === "stream_event") {
      const ev = parsed.event as Record<string, unknown> | undefined;
      if (!ev) return;
      const evType = typeof ev.type === "string" ? ev.type : undefined;

      if (evType === "content_block_delta") {
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          this.pushEvent(record, {
            type: "stream_delta",
            subtype: "text_delta",
            sessionId: record.sessionId,
            textDelta: delta.text,
          });
        }
        return;
      }

      if (evType === "content_block_start") {
        const block = ev.content_block as Record<string, unknown> | undefined;
        if (block?.type === "tool_use") {
          this.pushEvent(record, {
            type: "tool_use_start",
            subtype: "tool_use",
            sessionId: record.sessionId,
            toolUse: {
              id: typeof block.id === "string" ? block.id : undefined,
              name: typeof block.name === "string" ? block.name : "unknown_tool",
            },
          });
        }
      }
      return;
    }

    if (type === "assistant") {
      const msg = parsed.message as Record<string, unknown> | undefined;
      const content = msg?.content;
      if (Array.isArray(content)) {
        for (const item of content) {
          if (!item || typeof item !== "object") continue;
          const block = item as Record<string, unknown>;
          if (block.type === "tool_use") {
            const summary = summarizeUnknown(block.input, MAX_TOOL_OUTPUT_CHARS);
            this.pushEvent(record, {
              type: "tool_use",
              sessionId: record.sessionId,
              toolUse: {
                id: typeof block.id === "string" ? block.id : undefined,
                name: typeof block.name === "string" ? block.name : "unknown_tool",
                inputSummary: summary.text,
              },
            });
          } else if (block.type === "text" && typeof block.text === "string") {
            this.pushEvent(record, {
              type: "assistant_message",
              sessionId: record.sessionId,
              textDelta: truncateString(block.text, 16384).text,
            });
          }
        }
      }
      return;
    }

    if (type === "user") {
      const msg = parsed.message as Record<string, unknown> | undefined;
      const content = msg?.content;
      if (Array.isArray(content)) {
        for (const item of content) {
          if (!item || typeof item !== "object") continue;
          const block = item as Record<string, unknown>;
          if (block.type === "tool_result") {
            const raw =
              typeof block.content === "string"
                ? block.content
                : summarizeUnknown(block.content, MAX_TOOL_OUTPUT_CHARS).text;
            const truncated = truncateString(raw, MAX_TOOL_OUTPUT_CHARS);
            this.pushEvent(record, {
              type: "tool_result",
              sessionId: record.sessionId,
              toolResult: {
                toolUseId: typeof block.tool_use_id === "string" ? block.tool_use_id : undefined,
                output: truncated.text,
                isError: Boolean(block.is_error),
                isTruncated: truncated.isTruncated,
              },
            });
          }
        }
      }
      return;
    }

    if (type === "result") {
      const isError = Boolean(parsed.is_error);
      const rawResultText = typeof parsed.result === "string" ? parsed.result : "";
      const resultText = truncateString(rawResultText, 16384).text;
      const costUsd = typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : undefined;
      const durationMs = typeof parsed.duration_ms === "number" ? parsed.duration_ms : undefined;

      record.status = isError ? "error" : "idle";
      this.pushEvent(record, {
        type: "result",
        subtype,
        sessionId: record.sessionId,
        result: {
          resultText,
          isError,
          costUsd,
          durationMs,
        },
      });

      if (record.pendingWaiter) {
        clearTimeout(record.pendingWaiter.timer);
        const waiter = record.pendingWaiter;
        record.pendingWaiter = undefined;
        waiter.resolve({
          sessionId: record.sessionId,
          status: record.status,
          cursor: record.nextCursor,
          model: record.model,
          resultText,
          costUsd,
          durationMs,
          forkedFrom: waiter.forkedFrom,
        });
      }
      return;
    }

    // System / init / other events
    this.pushEvent(record, {
      type,
      subtype,
      sessionId: record.sessionId,
      rawType: type,
    });
  }

  private pushEvent(
    record: ManagedProcessRecord,
    partial: Omit<BufferedEvent, "cursor" | "timestamp">,
  ): BufferedEvent {
    const event: BufferedEvent = {
      ...partial,
      cursor: ++record.nextCursor,
      timestamp: Date.now(),
    };
    record.events.push(event);
    if (record.events.length > MAX_RING_BUFFER_EVENTS) {
      record.events.shift();
    }
    return event;
  }

  private async stopManagedRecord(record: ManagedProcessRecord): Promise<"sigint" | "sigterm"> {
    const child = record.child;
    if (!child || record.exited) {
      record.status = "stopped";
      return "sigint";
    }

    return await new Promise<"sigint" | "sigterm">((resolve) => {
      let settled = false;
      let method: "sigint" | "sigterm" = "sigint";

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(sigtermTimer);
        record.status = "stopped";
        resolve(method);
      };

      child.once("close", finish);

      try {
        child.kill("SIGINT");
      } catch {
        finish();
        return;
      }

      const sigtermTimer = setTimeout(() => {
        if (settled || record.exited) {
          finish();
          return;
        }
        method = "sigterm";
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        setTimeout(finish, 300);
      }, this.stopGraceMs);
    });
  }
}
