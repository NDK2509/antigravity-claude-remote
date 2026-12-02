import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { FALLBACK_CLAUDE_MODELS, ModelDiscovery } from "../src/discovery/ModelDiscovery.js";

function createMockInitializeScript(dir: string, mode: "success" | "fail"): string {
  const scriptPath = path.join(dir, `mock-init-${mode}.mjs`);
  const script =
    mode === "success"
      ? `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    const resp = {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: {
          models: [
            {
              value: "default",
              resolvedModel: "claude-opus-5-5",
              displayName: "Default (recommended)",
              description: "Opus 5.5 · Best for everyday, complex tasks",
              supportsEffort: true,
              supportedEffortLevels: ["low", "medium", "high"]
            },
            {
              value: "opus",
              resolvedModel: "claude-opus-5-5",
              displayName: "Opus 5.5",
              description: "For complex work and everyday tasks"
            },
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5-5",
              displayName: "Sonnet 5.5",
              description: "Most efficient for simpler tasks"
            },
            {
              value: "fable",
              resolvedModel: "claude-fable-5-2",
              displayName: "Fable 5.2",
              description: "For your toughest challenges"
            },
            {
              value: "claude-fable-5-1",
              resolvedModel: "claude-fable-5-1",
              displayName: "Fable 5.1",
              description: "Most capable for your hardest and longest-running tasks"
            },
            {
              value: "claude-opus-4-8",
              resolvedModel: "claude-opus-4-8",
              displayName: "Opus 4.8",
              description: "Best for everyday, complex tasks"
            },
            {
              value: "claude-opus-4-8",
              resolvedModel: "claude-opus-4-8",
              displayName: "Duplicate Should Be Ignored"
            }
          ]
        }
      }
    };
    process.stdout.write(JSON.stringify(resp) + "\\n");
    process.exit(0);
  }
});
`
      : `
process.stderr.write("CLI unavailable\\n");
process.exit(1);
`;
  fs.writeFileSync(scriptPath, script);
  return scriptPath;
}

test("ModelDiscovery parses initialize control_response, caches within TTL, supports forceRefresh, and deduplicates concurrent calls", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-models-"));
  const mockScript = createMockInitializeScript(tmpDir, "success");
  let spawnCount = 0;
  let capturedArgs: string[] = [];

  try {
    const discovery = new ModelDiscovery({
      cwd: tmpDir,
      cacheTtlMs: 60_000,
      spawnFn: (_cmd, args, opts) => {
        spawnCount += 1;
        capturedArgs = args;
        return spawn(process.execPath, [mockScript], {
          cwd: opts.cwd,
          stdio: opts.stdio,
        });
      },
    });

    assert.equal(discovery.getCachedModels(), undefined);

    // Concurrent calls should share one CLI spawn
    const [r1, r2] = await Promise.all([discovery.listModels(), discovery.listModels()]);
    assert.equal(spawnCount, 1);
    assert.ok(capturedArgs.includes("--no-session-persistence"));
    assert.equal(r1.source, "claude_cli");
    assert.equal(r2.source, "claude_cli");
    assert.equal(r1.models.length, 6);
    assert.deepEqual(
      r1.models.map((m) => m.displayName),
      ["Default (recommended)", "Opus 5.5", "Sonnet 5.5", "Fable 5.2", "Fable 5.1", "Opus 4.8"],
    );
    assert.equal(r1.models[0].resolvedModel, "claude-opus-5-5");
    assert.deepEqual(r1.models[0].supportedEffortLevels, ["low", "medium", "high"]);

    // Subsequent call within TTL uses cache
    const r3 = await discovery.listModels();
    assert.equal(spawnCount, 1);
    assert.equal(r3.models.length, 6);
    assert.ok(discovery.getCachedModels());

    // forceRefresh bypasses cache
    const r4 = await discovery.listModels({ forceRefresh: true });
    assert.equal(spawnCount, 2);
    assert.equal(r4.source, "claude_cli");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ModelDiscovery returns fallback models without caching when CLI fails", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-models-fail-"));
  const failScript = createMockInitializeScript(tmpDir, "fail");
  let spawnCount = 0;

  try {
    const discovery = new ModelDiscovery({
      cwd: tmpDir,
      spawnFn: (_cmd, _args, opts) => {
        spawnCount += 1;
        return spawn(process.execPath, [failScript], {
          cwd: opts.cwd,
          stdio: opts.stdio,
        });
      },
    });

    const first = await discovery.listModels();
    assert.equal(first.source, "fallback");
    assert.ok(first.error?.includes("CLI unavailable"));
    assert.deepEqual(
      first.models.map((m) => m.value),
      FALLBACK_CLAUDE_MODELS.map((m) => m.value),
    );
    assert.equal(discovery.getCachedModels(), undefined);

    // Next call retries CLI since fallback is not cached
    await discovery.listModels();
    assert.equal(spawnCount, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
