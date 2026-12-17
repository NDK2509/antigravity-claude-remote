import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { SessionKind, SessionStatus, SessionSummary } from "../types.js";
import { encodeClaudeProjectSlug, isSafeSessionId } from "../utils/strings.js";

const defaultExecFile = promisify(execFile);

export interface RawClaudeAgent {
  pid?: number;
  cwd?: string;
  kind?: string;
  startedAt?: number;
  updatedAt?: number;
  statusUpdatedAt?: number;
  sessionId?: string;
  name?: string;
  status?: string;
  waitingFor?: string;
}

export type ExecRunner = (
  cmd: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

export interface SessionDiscoveryOptions {
  claudeDir?: string;
  execRunner?: ExecRunner;
  managedSessionsProvider?: () => SessionSummary[];
  commandTimeoutMs?: number;
  maxHistoricalTranscripts?: number;
}

export function normalizeClaudeStatus(
  rawStatus?: string,
  defaultIfMissing: SessionStatus = "stopped",
): SessionStatus {
  const normalized = (rawStatus ?? "").trim().toLowerCase();
  if (!normalized) {
    return defaultIfMissing;
  }
  switch (normalized) {
    case "running":
    case "busy":
    case "active":
    case "streaming":
    case "working":
    case "thinking":
    case "in_progress":
    case "executing":
    case "responding":
    case "tool_use":
      return "running";
    case "waiting":
    case "waiting_for_input":
    case "waiting_for_permission":
    case "blocked":
    case "needs_input":
    case "awaiting_input":
    case "permission":
    case "input_needed":
      return "waiting";
    case "idle":
    case "ready":
      return "idle";
    case "error":
    case "failed":
      return "error";
    case "stopped":
    case "completed":
    case "exited":
    default:
      return "stopped";
  }
}

export function isLiveSessionStatus(status: SessionStatus): boolean {
  return status === "running" || status === "waiting" || status === "idle";
}

export function normalizeClaudeKind(rawKind?: string): SessionKind {
  switch ((rawKind ?? "").toLowerCase()) {
    case "interactive":
      return "interactive";
    case "managed":
      return "managed";
    case "background":
    case "bg":
    default:
      return "background";
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

/**
 * Discovers local Claude Code sessions via `claude agents --json`,
 * `~/.claude/sessions/*.json`, `~/.claude/projects/`, and active managed processes.
 */
export class SessionDiscovery {
  private readonly claudeDir: string;
  private readonly execRunner: ExecRunner;
  private readonly managedSessionsProvider?: () => SessionSummary[];
  private readonly commandTimeoutMs: number;
  private readonly maxHistoricalTranscripts: number;

  constructor(options: SessionDiscoveryOptions = {}) {
    this.claudeDir = options.claudeDir ?? path.join(os.homedir(), ".claude");
    this.execRunner =
      options.execRunner ??
      (async (cmd, args, timeoutMs) => {
        const res = await defaultExecFile(cmd, args, {
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
        });
        return { stdout: res.stdout, stderr: res.stderr };
      });
    this.managedSessionsProvider = options.managedSessionsProvider;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 5000;
    this.maxHistoricalTranscripts = options.maxHistoricalTranscripts ?? 25;
  }

  get projectsDir(): string {
    return path.join(this.claudeDir, "projects");
  }

  get sessionsDir(): string {
    return path.join(this.claudeDir, "sessions");
  }

  /**
   * Lists normalized Claude sessions, enriched with transcript metadata.
   */
  async listSessions(options?: {
    cwd?: string;
    includeCompleted?: boolean;
  }): Promise<SessionSummary[]> {
    const includeCompleted = options?.includeCompleted ?? true;
    const byId = new Map<string, SessionSummary>();

    // 1a. Primary discovery: `claude agents --json [--all]`
    const cliAgents = await this.queryClaudeAgents(includeCompleted);
    if (cliAgents !== null) {
      for (const agent of cliAgents) {
        if (!agent.sessionId || !isSafeSessionId(agent.sessionId)) continue;
        const cwd = agent.cwd ?? "";
        const defaultIfMissing: SessionStatus =
          agent.pid && isPidAlive(agent.pid) ? "idle" : "stopped";
        const summary = this.enrichWithTranscript({
          sessionId: agent.sessionId,
          name: agent.name || (cwd ? path.basename(cwd) : agent.sessionId.slice(0, 8)),
          cwd,
          status: normalizeClaudeStatus(agent.status, defaultIfMissing),
          waitingFor: agent.waitingFor,
          kind: normalizeClaudeKind(agent.kind),
          startedAt: agent.startedAt ?? 0,
          pid: agent.pid,
          transcriptExists: false,
        });
        byId.set(summary.sessionId, summary);
      }
    }

    // 1b. Always merge live ~/.claude/sessions/*.json files as real-time source of truth
    for (const sess of await this.readSessionFiles()) {
      const existing = byId.get(sess.sessionId);
      if (!existing) {
        byId.set(sess.sessionId, sess);
      } else {
        byId.set(
          sess.sessionId,
          this.enrichWithTranscript({
            ...existing,
            status: sess.status,
            waitingFor: sess.waitingFor,
            pid: sess.pid ?? existing.pid,
            name: sess.name || existing.name,
            cwd: sess.cwd || existing.cwd,
            startedAt: sess.startedAt || existing.startedAt,
          }),
        );
      }
    }

    // 2. Overlay active/managed sessions from ClaudeProcessManager
    if (this.managedSessionsProvider) {
      for (const managed of this.managedSessionsProvider()) {
        const existing = byId.get(managed.sessionId);
        if (
          existing &&
          isLiveSessionStatus(existing.status) &&
          !isLiveSessionStatus(managed.status)
        ) {
          // Do not clobber a live external session with a stale exited managed record
          const merged =
            !existing.model && managed.model
              ? { ...existing, model: managed.model }
              : existing;
          byId.set(merged.sessionId, merged);
          continue;
        }
        const merged: SessionSummary = this.enrichWithTranscript({
          ...existing,
          ...managed,
          name:
            managed.name ||
            existing?.name ||
            path.basename(managed.cwd || "") ||
            managed.sessionId.slice(0, 8),
        });
        byId.set(merged.sessionId, merged);
      }
    }

    // 3. Optionally discover recent persisted transcripts from ~/.claude/projects/*/*.jsonl
    if (includeCompleted) {
      const historical = await this.scanRecentTranscripts(byId);
      for (const item of historical) {
        if (!byId.has(item.sessionId)) {
          byId.set(item.sessionId, item);
        }
      }
    }

    let results = Array.from(byId.values());

    if (options?.cwd) {
      const normalizedFilter = path.resolve(options.cwd);
      results = results.filter((s) => {
        if (!s.cwd) return false;
        const resolvedCwd = path.resolve(s.cwd);
        return (
          resolvedCwd === normalizedFilter ||
          resolvedCwd.startsWith(normalizedFilter + path.sep)
        );
      });
    }

    // Sort: running/waiting first, then idle, then stopped; newest startedAt first
    const statusWeight: Record<SessionStatus, number> = {
      running: 0,
      waiting: 1,
      idle: 2,
      error: 3,
      stopped: 4,
    };
    results.sort((a, b) => {
      const sw = statusWeight[a.status] - statusWeight[b.status];
      if (sw !== 0) return sw;
      return (b.startedAt ?? 0) - (a.startedAt ?? 0);
    });

    return results;
  }

  /**
   * Resolves the on-disk `.jsonl` transcript path for a sessionId, or undefined if not found.
   */
  resolveTranscriptPath(sessionId: string, cwdHint?: string): string | undefined {
    if (!isSafeSessionId(sessionId)) {
      return undefined;
    }

    if (cwdHint) {
      const slug = encodeClaudeProjectSlug(cwdHint);
      const candidate = path.join(this.projectsDir, slug, `${sessionId}.jsonl`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    try {
      const projectDirs = fs.readdirSync(this.projectsDir, { withFileTypes: true });
      for (const entry of projectDirs) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(this.projectsDir, entry.name, `${sessionId}.jsonl`);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      // projectsDir may not exist yet
    }

    return undefined;
  }

  async findSessionById(sessionId: string): Promise<SessionSummary | undefined> {
    const all = await this.listSessions({ includeCompleted: true });
    return all.find((s) => s.sessionId === sessionId);
  }

  private async queryClaudeAgents(includeCompleted: boolean): Promise<RawClaudeAgent[] | null> {
    const args = ["agents", "--json"];
    if (includeCompleted) {
      args.push("--all");
    }
    try {
      const { stdout } = await this.execRunner("claude", args, this.commandTimeoutMs);
      const trimmed = stdout.trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed as RawClaudeAgent[];
      }
      return null;
    } catch {
      return null;
    }
  }

  private async readSessionFiles(): Promise<SessionSummary[]> {
    const byId = new Map<string, { summary: SessionSummary; freshness: number }>();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.sessionsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const fullPath = path.join(this.sessionsDir, entry.name);
      try {
        const raw = fs.readFileSync(fullPath, "utf8");
        const parsed = JSON.parse(raw) as RawClaudeAgent;
        if (!parsed.sessionId || !isSafeSessionId(parsed.sessionId)) continue;
        if (parsed.pid && !isPidAlive(parsed.pid)) continue;
        const cwd = parsed.cwd ?? "";
        const defaultIfMissing: SessionStatus = parsed.pid ? "idle" : "stopped";
        const summary = this.enrichWithTranscript({
          sessionId: parsed.sessionId,
          name: parsed.name || (cwd ? path.basename(cwd) : parsed.sessionId.slice(0, 8)),
          cwd,
          status: normalizeClaudeStatus(parsed.status, defaultIfMissing),
          waitingFor: parsed.waitingFor,
          kind: normalizeClaudeKind(parsed.kind),
          startedAt: parsed.startedAt ?? 0,
          pid: parsed.pid,
          transcriptExists: false,
        });
        const freshness = parsed.statusUpdatedAt ?? parsed.updatedAt ?? parsed.startedAt ?? 0;
        const prev = byId.get(summary.sessionId);
        if (!prev || freshness >= prev.freshness) {
          byId.set(summary.sessionId, { summary, freshness });
        }
      } catch {
        // Skip unreadable or malformed session file
      }
    }

    return Array.from(byId.values(), (item) => item.summary);
  }

  private async scanRecentTranscripts(
    existingById: Map<string, SessionSummary>,
  ): Promise<SessionSummary[]> {
    let projectDirs: fs.Dirent[];
    try {
      projectDirs = fs.readdirSync(this.projectsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const candidates: Array<{
      sessionId: string;
      filePath: string;
      mtimeMs: number;
      size: number;
      slug: string;
    }> = [];

    for (const dir of projectDirs) {
      if (!dir.isDirectory()) continue;
      const dirPath = path.join(this.projectsDir, dir.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const sessionId = file.name.slice(0, -".jsonl".length);
        if (!isSafeSessionId(sessionId) || existingById.has(sessionId)) continue;
        const filePath = path.join(dirPath, file.name);
        try {
          const stat = fs.statSync(filePath);
          if (stat.size === 0) continue;
          candidates.push({
            sessionId,
            filePath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            slug: dir.name,
          });
        } catch {
          // ignore
        }
      }
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const top = candidates.slice(0, this.maxHistoricalTranscripts);

    return top.map((c) => {
      const meta = this.extractTranscriptHeaderMeta(c.filePath);
      const cwd = meta.cwd ?? "";
      const name = meta.title || (cwd ? path.basename(cwd) : c.slug.replace(/^-/, "")) || c.sessionId.slice(0, 8);
      return {
        sessionId: c.sessionId,
        name,
        cwd,
        status: "stopped" as const,
        kind: "interactive" as const,
        startedAt: Math.round(c.mtimeMs),
        transcriptPath: c.filePath,
        transcriptExists: true,
        transcriptSizeBytes: c.size,
      };
    });
  }

  private extractTranscriptHeaderMeta(filePath: string): { cwd?: string; title?: string } {
    try {
      const fd = fs.openSync(filePath, "r");
      try {
        const buf = Buffer.alloc(16384);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        const chunk = buf.toString("utf8", 0, bytesRead);
        const lines = chunk.split("\n");
        let cwd: string | undefined;
        let title: string | undefined;
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            if (!cwd && typeof parsed.cwd === "string") {
              cwd = parsed.cwd;
            }
            if (!cwd && parsed.type === "attachment") {
              const snap = (parsed.attachment as Record<string, unknown> | undefined)?.snapshot as
                | Record<string, unknown>
                | undefined;
              if (typeof snap?.workingDirectory === "string") {
                cwd = snap.workingDirectory;
              }
            }
            if (!title && parsed.type === "ai-title" && typeof parsed.aiTitle === "string") {
              title = parsed.aiTitle;
            }
            if (cwd && title) break;
          } catch {
            // Partial last line in 16KB slice is expected
          }
        }
        return { cwd, title };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return {};
    }
  }

  private enrichWithTranscript(summary: SessionSummary): SessionSummary {
    const transcriptPath =
      summary.transcriptPath ?? this.resolveTranscriptPath(summary.sessionId, summary.cwd);
    if (!transcriptPath) {
      return {
        ...summary,
        transcriptExists: false,
      };
    }
    try {
      const stat = fs.statSync(transcriptPath);
      return {
        ...summary,
        transcriptPath,
        transcriptExists: true,
        transcriptSizeBytes: stat.size,
      };
    } catch {
      return {
        ...summary,
        transcriptPath,
        transcriptExists: false,
      };
    }
  }
}
