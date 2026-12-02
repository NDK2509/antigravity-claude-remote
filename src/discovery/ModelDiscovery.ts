import { type ChildProcess, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as os from "node:os";
import type { ClaudeModelInfo, ListModelsResult } from "../types.js";

export type ModelSpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["pipe", "pipe", "pipe"]; env?: NodeJS.ProcessEnv },
) => ChildProcess;

export interface ModelDiscoveryOptions {
  spawnFn?: ModelSpawnFn;
  timeoutMs?: number;
  cacheTtlMs?: number;
  cwd?: string;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

export const FALLBACK_CLAUDE_MODELS: ClaudeModelInfo[] = [
  {
    value: "default",
    displayName: "Default",
    description: "Use Claude CLI default model",
  },
  {
    value: "opus",
    displayName: "Opus",
    description: "For complex work and everyday tasks",
  },
  {
    value: "sonnet",
    displayName: "Sonnet",
    description: "Most efficient for everyday coding",
  },
  {
    value: "haiku",
    displayName: "Haiku",
    description: "Fastest for quick answers",
  },
  {
    value: "fable",
    displayName: "Fable",
    description: "For your toughest challenges",
  },
];

function cloneModels(models: ClaudeModelInfo[]): ClaudeModelInfo[] {
  return models.map((m) => ({
    ...m,
    ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}),
  }));
}

function normalizeModelEntries(rawModels: unknown[]): ClaudeModelInfo[] {
  const seen = new Set<string>();
  const out: ClaudeModelInfo[] = [];

  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const value = typeof raw.value === "string" ? raw.value.trim() : "";
    if (!value || seen.has(value)) continue;
    seen.add(value);

    const displayName =
      typeof raw.displayName === "string" && raw.displayName.trim()
        ? raw.displayName.trim()
        : value;

    const entry: ClaudeModelInfo = {
      value,
      displayName,
    };

    if (typeof raw.resolvedModel === "string" && raw.resolvedModel.trim()) {
      entry.resolvedModel = raw.resolvedModel.trim();
    }
    if (typeof raw.description === "string" && raw.description.trim()) {
      entry.description = raw.description.trim();
    }
    if (typeof raw.supportsEffort === "boolean") {
      entry.supportsEffort = raw.supportsEffort;
    }
    if (Array.isArray(raw.supportedEffortLevels)) {
      const levels = raw.supportedEffortLevels.filter((v): v is string => typeof v === "string");
      if (levels.length > 0) {
        entry.supportedEffortLevels = levels;
      }
    }
    if (typeof raw.supportsAdaptiveThinking === "boolean") {
      entry.supportsAdaptiveThinking = raw.supportsAdaptiveThinking;
    }
    if (typeof raw.supportsFastMode === "boolean") {
      entry.supportsFastMode = raw.supportsFastMode;
    }
    if (typeof raw.supportsAutoMode === "boolean") {
      entry.supportsAutoMode = raw.supportsAutoMode;
    }
    if (typeof raw.supportsThinkingOff === "boolean") {
      entry.supportsThinkingOff = raw.supportsThinkingOff;
    }

    out.push(entry);
  }

  return out;
}

/**
 * Discovers available Claude models by querying the local `claude` CLI's
 * `stream-json` `initialize` control protocol (the same catalog used by Claude Desktop).
 */
export class ModelDiscovery {
  private readonly spawnFn: ModelSpawnFn;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly cwd: string;

  private cache?: ListModelsResult;
  private inFlight?: Promise<ListModelsResult>;

  constructor(options: ModelDiscoveryOptions = {}) {
    this.spawnFn =
      options.spawnFn ??
      ((cmd, args, opts) =>
        spawn(cmd, args, {
          cwd: opts.cwd,
          stdio: opts.stdio,
          env: opts.env,
        }));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.cwd = options.cwd ?? os.tmpdir();
  }

  getCachedModels(): ListModelsResult | undefined {
    if (!this.cache) return undefined;
    if (Date.now() - this.cache.fetchedAt >= this.cacheTtlMs) {
      return undefined;
    }
    return {
      ...this.cache,
      models: cloneModels(this.cache.models),
    };
  }

  async listModels(options?: { forceRefresh?: boolean }): Promise<ListModelsResult> {
    if (!options?.forceRefresh) {
      const cached = this.getCachedModels();
      if (cached) {
        return cached;
      }
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    const fetchPromise = this.fetchFromCli().finally(() => {
      if (this.inFlight === fetchPromise) {
        this.inFlight = undefined;
      }
    });
    this.inFlight = fetchPromise;
    return fetchPromise;
  }

  private async fetchFromCli(): Promise<ListModelsResult> {
    const requestId = `models_${crypto.randomUUID()}`;
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
    ];

    return await new Promise<ListModelsResult>((resolve) => {
      let child: ChildProcess;
      try {
        child = this.spawnFn("claude", args, {
          cwd: this.cwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: process.env,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        resolve(this.makeFallbackResult(`Failed to spawn claude CLI: ${msg}`));
        return;
      }

      let settled = false;
      let stdoutRemainder = "";
      let stderrText = "";

      const cleanupChild = () => {
        try {
          if (child.exitCode === null && !child.killed) {
            child.kill("SIGTERM");
          }
        } catch {
          // ignore cleanup failures
        }
      };

      const finish = (result: ListModelsResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupChild();
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish(this.makeFallbackResult(`Timed out querying Claude models after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }

        if (parsed.type !== "control_response") return;
        const outer = parsed.response as Record<string, unknown> | undefined;
        if (!outer || outer.request_id !== requestId) return;

        if (outer.subtype === "success") {
          const inner = outer.response as Record<string, unknown> | undefined;
          const rawModels = inner?.models;
          if (Array.isArray(rawModels)) {
            const normalized = normalizeModelEntries(rawModels);
            if (normalized.length > 0) {
              const successResult: ListModelsResult = {
                models: normalized,
                source: "claude_cli",
                fetchedAt: Date.now(),
              };
              this.cache = {
                ...successResult,
                models: cloneModels(normalized),
              };
              finish(successResult);
              return;
            }
          }
          finish(this.makeFallbackResult("Claude initialize response contained no models."));
          return;
        }

        const errMsg =
          typeof outer.error === "string" && outer.error
            ? outer.error
            : `Claude initialize failed (${String(outer.subtype ?? "error")})`;
        finish(this.makeFallbackResult(errMsg));
      };

      child.stdout?.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const combined = stdoutRemainder + chunk.toString();
        const lines = combined.split("\n");
        stdoutRemainder = lines.pop() ?? "";
        for (const line of lines) {
          handleLine(line);
          if (settled) return;
        }
      });

      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (stderrText.length < 2048) {
          stderrText += chunk.toString();
        }
      });

      child.on("error", (err) => {
        finish(this.makeFallbackResult(`Claude CLI error: ${err.message}`));
      });

      child.on("close", (code, signal) => {
        if (settled) return;
        if (stdoutRemainder.trim()) {
          handleLine(stdoutRemainder);
          stdoutRemainder = "";
        }
        if (settled) return;
        const detail = stderrText.trim();
        finish(
          this.makeFallbackResult(
            `Claude CLI exited before returning models (code=${code}, signal=${signal})${detail ? `: ${detail}` : ""}`,
          ),
        );
      });

      try {
        const initReq = JSON.stringify({
          type: "control_request",
          request_id: requestId,
          request: { subtype: "initialize" },
        });
        child.stdin?.write(initReq + "\n");
        child.stdin?.end();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        finish(this.makeFallbackResult(`Failed writing initialize request: ${msg}`));
      }
    });
  }

  private makeFallbackResult(error: string): ListModelsResult {
    return {
      models: cloneModels(FALLBACK_CLAUDE_MODELS),
      source: "fallback",
      fetchedAt: Date.now(),
      error,
    };
  }
}
