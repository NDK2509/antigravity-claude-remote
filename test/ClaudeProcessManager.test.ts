import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  ClaudeProcessManager,
  MAX_RING_BUFFER_EVENTS,
} from "../src/process/ClaudeProcessManager.js";

function createMockClaudeScript(dir: string): string {
  const scriptPath = path.join(dir, "mock-claude.mjs");
  const script = `
import readline from "node:readline";
const args = process.argv.slice(2);
const isFork = args.includes("--fork-session");
const resumeIdx = args.indexOf("--resume");
const resumeId = resumeIdx >= 0 ? args[resumeIdx + 1] : null;
const sessionId = isFork ? "forked-session-999" : (resumeId || "new-session-123");

const rl = readline.createInterface({ input: process.stdin });
let first = true;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const prompt = msg?.message?.content || "";
  if (first) {
    first = false;
    process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: sessionId }) + "\\n");
  }
  if (prompt === "BURST") {
    for (let i = 0; i < 2100; i++) {
      process.stdout.write(JSON.stringify({
        type: "stream_event",
        session_id: sessionId,
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } }
      }) + "\\n");
    }
    process.stdout.write(JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 10,
      total_cost_usd: 0.001,
      result: "burst-done",
      session_id: sessionId
    }) + "\\n");
    return;
  }
  if (prompt === "HANG") {
    // Stay alive without emitting result so stopSession can interrupt it
    process.stdout.write(JSON.stringify({
      type: "stream_event",
      session_id: sessionId,
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "working..." } }
    }) + "\\n");
    return;
  }
  process.stdout.write(JSON.stringify({
    type: "stream_event",
    session_id: sessionId,
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "Echo: " } }
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "stream_event",
    session_id: sessionId,
    event: { type: "content_block_delta", delta: { type: "text_delta", text: prompt } }
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 42,
    total_cost_usd: 0.0025,
    result: "Echo: " + prompt,
    session_id: sessionId
  }) + "\\n");
});
`;
  fs.writeFileSync(scriptPath, script);
  return scriptPath;
}

test("ClaudeProcessManager validates cwd before spawning", async () => {
  const mgr = new ClaudeProcessManager();
  await assert.rejects(
    () =>
      mgr.sendPrompt({
        prompt: "hi",
        cwd: "/nonexistent/path/xyz-12345",
        waitForCompletion: true,
      }),
    /Working directory does not exist/,
  );
});

test("ClaudeProcessManager handles multi-turn NDJSON streaming, fork-session, ring buffer cap, and SIGINT stop", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-proc-"));
  const mockScript = createMockClaudeScript(tmpDir);
  const spawnedArgs: string[][] = [];

  const mgr = new ClaudeProcessManager({
    spawnFn: (_cmd, args, opts) => {
      spawnedArgs.push(args);
      return spawn(process.execPath, [mockScript, ...args], {
        cwd: opts.cwd,
        stdio: opts.stdio,
      });
    },
    stopGraceMs: 500,
  });

  try {
    // 1. New session with waitForCompletion=true
    const res1 = await mgr.sendPrompt({
      prompt: "hello claude",
      cwd: tmpDir,
      permissionMode: "plan",
      waitForCompletion: true,
    });
    assert.equal(res1.sessionId, "new-session-123");
    assert.equal(res1.status, "idle");
    assert.equal(res1.resultText, "Echo: hello claude");
    assert.equal(res1.costUsd, 0.0025);
    assert.ok(spawnedArgs[0].includes("--permission-mode"));
    assert.ok(spawnedArgs[0].includes("plan"));

    // 2. Follow-up turn reuses open stdin process (still 1 spawn!)
    const res2 = await mgr.sendPrompt({
      prompt: "second turn",
      sessionId: "new-session-123",
      permissionMode: "plan",
      waitForCompletion: true,
    });
    assert.equal(res2.resultText, "Echo: second turn");
    assert.equal(spawnedArgs.length, 1);

    // 3. Fork session spawns a new process with --fork-session
    const resFork = await mgr.sendPrompt({
      prompt: "forked turn",
      sessionId: "new-session-123",
      cwd: tmpDir,
      forkSession: true,
      permissionMode: "acceptEdits",
      waitForCompletion: true,
    });
    assert.equal(resFork.sessionId, "forked-session-999");
    assert.equal(resFork.forkedFrom, "new-session-123");
    assert.equal(spawnedArgs.length, 2);
    assert.ok(spawnedArgs[1].includes("--fork-session"));

    // 4. Ring buffer caps at MAX_RING_BUFFER_EVENTS (2000) with monotonic cursors
    await mgr.sendPrompt({
      prompt: "BURST",
      sessionId: "new-session-123",
      permissionMode: "plan",
      waitForCompletion: true,
    });
    const polled = mgr.pollEvents("new-session-123", 0);
    assert.equal(polled.events.length, MAX_RING_BUFFER_EVENTS);
    assert.ok(polled.nextCursor > MAX_RING_BUFFER_EVENTS);
    const tailPoll = mgr.pollEvents("new-session-123", polled.nextCursor - 2);
    assert.equal(tailPoll.events.length, 2);

    // 5. Async turn + stopSession sends SIGINT
    const hangStart = await mgr.sendPrompt({
      prompt: "HANG",
      sessionId: "new-session-123",
      permissionMode: "plan",
      waitForCompletion: false,
    });
    assert.equal(hangStart.status, "running");

    const stopped = await mgr.stopSession("new-session-123");
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.status, "stopped");
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ClaudeProcessManager passes --model and restarts managed session when model changes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-model-"));
  const mockScript = createMockClaudeScript(tmpDir);
  const spawnedArgs: string[][] = [];

  const mgr = new ClaudeProcessManager({
    spawnFn: (_cmd, args, opts) => {
      spawnedArgs.push(args);
      return spawn(process.execPath, [mockScript, ...args], {
        cwd: opts.cwd,
        stdio: opts.stdio,
      });
    },
    stopGraceMs: 500,
  });

  try {
    // 1. Explicit model alias passes --model opus
    const res1 = await mgr.sendPrompt({
      prompt: "first",
      cwd: tmpDir,
      model: "opus",
      waitForCompletion: true,
    });
    assert.equal(res1.model, "opus");
    assert.equal(spawnedArgs.length, 1);
    const modelFlagIdx = spawnedArgs[0].indexOf("--model");
    assert.ok(modelFlagIdx >= 0);
    assert.equal(spawnedArgs[0][modelFlagIdx + 1], "opus");

    // 2. Follow-up with same model reuses the existing process
    const res2 = await mgr.sendPrompt({
      prompt: "second",
      sessionId: res1.sessionId,
      model: "opus",
      waitForCompletion: true,
    });
    assert.equal(res2.model, "opus");
    assert.equal(spawnedArgs.length, 1);

    // 3. Changing model stops and respawns with --model sonnet --resume
    const res3 = await mgr.sendPrompt({
      prompt: "third",
      sessionId: res1.sessionId,
      model: "sonnet",
      waitForCompletion: true,
    });
    assert.equal(res3.model, "sonnet");
    assert.equal(spawnedArgs.length, 2);
    assert.ok(spawnedArgs[1].includes("--model"));
    assert.ok(spawnedArgs[1].includes("sonnet"));
    assert.ok(spawnedArgs[1].includes("--resume"));

    // 4. 'default' omits --model flag
    const res4 = await mgr.sendPrompt({
      prompt: "fourth",
      sessionId: res1.sessionId,
      model: "default",
      waitForCompletion: true,
    });
    assert.equal(res4.model, undefined);
    assert.equal(spawnedArgs.length, 3);
    assert.ok(!spawnedArgs[2].includes("--model"));

    // 5. Invalid model identifier rejects cleanly
    await assert.rejects(
      () =>
        mgr.sendPrompt({
          prompt: "bad",
          cwd: tmpDir,
          model: "--bad flag",
          waitForCompletion: true,
        }),
      /Invalid Claude model identifier/,
    );
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ClaudeProcessManager pollEvents reports managed=false for external sessions and managed=true for owned sessions", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-poll-"));
  const mockScript = createMockClaudeScript(tmpDir);

  const mgr = new ClaudeProcessManager({
    spawnFn: (_cmd, args, opts) =>
      spawn(process.execPath, [mockScript, ...args], {
        cwd: opts.cwd,
        stdio: opts.stdio,
      }),
    stopGraceMs: 500,
  });

  try {
    const externalPoll = mgr.pollEvents("unknown-external-session", 0);
    assert.equal(externalPoll.managed, false);
    assert.equal(externalPoll.status, "stopped");
    assert.deepEqual(externalPoll.events, []);

    const res = await mgr.sendPrompt({
      prompt: "hello",
      cwd: tmpDir,
      waitForCompletion: true,
    });
    const managedPoll = mgr.pollEvents(res.sessionId, 0);
    assert.equal(managedPoll.managed, true);
    assert.equal(managedPoll.status, "idle");
    assert.ok(managedPoll.events.length > 0);
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
