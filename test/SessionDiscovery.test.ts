import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { normalizeClaudeStatus, SessionDiscovery } from "../src/discovery/SessionDiscovery.js";
import { encodeClaudeProjectSlug } from "../src/utils/strings.js";

function makeTempClaudeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-disc-"));
  fs.mkdirSync(path.join(dir, "projects"), { recursive: true });
  fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
  return dir;
}

test("SessionDiscovery parses claude agents --json output and enriches transcript metadata", async () => {
  const claudeDir = makeTempClaudeDir();
  try {
    const cwd = "/home/test/workspace-alpha";
    const slug = encodeClaudeProjectSlug(cwd);
    const projDir = path.join(claudeDir, "projects", slug);
    fs.mkdirSync(projDir, { recursive: true });
    const transcriptFile = path.join(projDir, "sess-111.jsonl");
    fs.writeFileSync(transcriptFile, '{"type":"user","message":{"role":"user","content":"hi"}}\n');

    const discovery = new SessionDiscovery({
      claudeDir,
      execRunner: async (_cmd, args) => {
        assert.deepEqual(args, ["agents", "--json", "--all"]);
        return {
          stdout: JSON.stringify([
            {
              pid: 1234,
              cwd,
              kind: "interactive",
              startedAt: 1700000000000,
              sessionId: "sess-111",
              name: "alpha-11",
              status: "busy",
            },
            {
              pid: 5678,
              cwd: "/home/test/workspace-beta",
              kind: "background",
              startedAt: 1700000001000,
              sessionId: "sess-222",
              name: "beta-22",
              status: "waiting",
              waitingFor: "permission",
            },
          ]),
          stderr: "",
        };
      },
    });

    const sessions = await discovery.listSessions();
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].sessionId, "sess-111");
    assert.equal(sessions[0].status, "running"); // busy -> running
    assert.equal(sessions[0].transcriptExists, true);
    assert.equal(sessions[0].transcriptPath, transcriptFile);
    assert.ok((sessions[0].transcriptSizeBytes ?? 0) > 0);

    assert.equal(sessions[1].sessionId, "sess-222");
    assert.equal(sessions[1].status, "waiting");
    assert.equal(sessions[1].waitingFor, "permission");
    assert.equal(sessions[1].transcriptExists, false);

    // Filter by cwd prefix
    const filtered = await discovery.listSessions({ cwd: "/home/test/workspace-alpha" });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].sessionId, "sess-111");
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("SessionDiscovery falls back to ~/.claude/sessions/*.json and historical transcripts", async () => {
  const claudeDir = makeTempClaudeDir();
  try {
    // Active fallback session using current process.pid (guaranteed alive)
    fs.writeFileSync(
      path.join(claudeDir, "sessions", "live.json"),
      JSON.stringify({
        pid: process.pid,
        sessionId: "sess-live",
        cwd: "/tmp/live-repo",
        kind: "interactive",
        startedAt: 1700000005000,
        name: "live-repo-1",
        status: "idle",
      }),
    );
    // Dead PID should be ignored
    fs.writeFileSync(
      path.join(claudeDir, "sessions", "dead.json"),
      JSON.stringify({
        pid: 99999999,
        sessionId: "sess-dead",
        cwd: "/tmp/dead-repo",
        kind: "interactive",
        startedAt: 1700000001000,
        status: "idle",
      }),
    );

    // Historical transcript
    const histDir = path.join(claudeDir, "projects", "-tmp-hist-repo");
    fs.mkdirSync(histDir, { recursive: true });
    fs.writeFileSync(
      path.join(histDir, "sess-hist.jsonl"),
      [
        JSON.stringify({ type: "ai-title", aiTitle: "Fix auth bug" }),
        JSON.stringify({ type: "user", cwd: "/tmp/hist-repo", message: { role: "user", content: "hello" } }),
      ].join("\n") + "\n",
    );

    const discovery = new SessionDiscovery({
      claudeDir,
      execRunner: async () => {
        throw new Error("claude CLI unavailable");
      },
    });

    const sessions = await discovery.listSessions({ includeCompleted: true });
    const ids = sessions.map((s) => s.sessionId);
    assert.ok(ids.includes("sess-live"));
    assert.ok(!ids.includes("sess-dead"));
    assert.ok(ids.includes("sess-hist"));

    const hist = sessions.find((s) => s.sessionId === "sess-hist")!;
    assert.equal(hist.cwd, "/tmp/hist-repo");
    assert.equal(hist.name, "Fix auth bug");
    assert.equal(hist.status, "stopped");

    // Path traversal guard
    assert.equal(discovery.resolveTranscriptPath("../../etc/passwd"), undefined);
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("normalizeClaudeStatus handles Claude status synonyms and defaultIfMissing", () => {
  assert.equal(normalizeClaudeStatus("working"), "running");
  assert.equal(normalizeClaudeStatus("thinking"), "running");
  assert.equal(normalizeClaudeStatus("in_progress"), "running");
  assert.equal(normalizeClaudeStatus("executing"), "running");
  assert.equal(normalizeClaudeStatus("responding"), "running");
  assert.equal(normalizeClaudeStatus("needs_input"), "waiting");
  assert.equal(normalizeClaudeStatus("awaiting_input"), "waiting");
  assert.equal(normalizeClaudeStatus("permission"), "waiting");
  assert.equal(normalizeClaudeStatus("ready"), "idle");
  assert.equal(normalizeClaudeStatus(undefined, "idle"), "idle");
  assert.equal(normalizeClaudeStatus("", "idle"), "idle");
  assert.equal(normalizeClaudeStatus(undefined), "stopped");
});

test("SessionDiscovery prefers fresher live session files and prevents exited managed records from clobbering live sessions", async () => {
  const claudeDir = makeTempClaudeDir();
  try {
    // Older session file (stale idle) and newer session file (busy -> running) for same sessionId
    fs.writeFileSync(
      path.join(claudeDir, "sessions", "older.json"),
      JSON.stringify({
        pid: process.pid,
        sessionId: "sess-shared",
        cwd: "/tmp/shared-repo",
        kind: "interactive",
        startedAt: 1700000000000,
        statusUpdatedAt: 1700000001000,
        name: "shared-task",
        status: "idle",
      }),
    );
    fs.writeFileSync(
      path.join(claudeDir, "sessions", "newer.json"),
      JSON.stringify({
        pid: process.pid,
        sessionId: "sess-shared",
        cwd: "/tmp/shared-repo",
        kind: "interactive",
        startedAt: 1700000000000,
        statusUpdatedAt: 1700000099000,
        name: "shared-task",
        status: "busy",
      }),
    );

    const discovery = new SessionDiscovery({
      claudeDir,
      execRunner: async () => ({
        stdout: JSON.stringify([
          {
            pid: process.pid,
            cwd: "/tmp/shared-repo",
            kind: "interactive",
            startedAt: 1700000000000,
            sessionId: "sess-shared",
            name: "shared-task",
            // Simulate stale CLI status vs fresher ~/.claude/sessions/*.json
            status: "waiting",
            waitingFor: "input needed",
          },
        ]),
        stderr: "",
      }),
      managedSessionsProvider: () => [
        {
          sessionId: "sess-shared",
          name: "shared-task",
          cwd: "/tmp/shared-repo",
          status: "stopped",
          kind: "managed",
          model: "opus",
          startedAt: 1700000000000,
          transcriptExists: false,
        },
      ],
    });

    const sessions = await discovery.listSessions({ includeCompleted: true });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, "sess-shared");
    assert.equal(sessions[0].status, "running");
    assert.equal(sessions[0].kind, "interactive");
    assert.equal(sessions[0].waitingFor, undefined);
    assert.equal(sessions[0].model, "opus");
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
