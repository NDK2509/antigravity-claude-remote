import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);

async function verifyServerBundle(serverPath: string): Promise<void> {
  assert.ok(fs.existsSync(serverPath), `Missing built server bundle at ${serverPath}`);

  const client = new Client({ name: "claude-bridge-test-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    // Launch from /tmp to verify UI HTML resolution does not rely on process.cwd()
    cwd: os.tmpdir(),
  });

  await client.connect(transport);
  try {
    const caps = client.getServerCapabilities();
    assert.ok(caps?.resources, "Server must declare resources capability");
    assert.ok(caps?.tools, "Server must declare tools capability");

    // Verify all 7 tools and visibility/entrypoint metadata
    const toolsResp = await client.listTools();
    const byName = new Map(toolsResp.tools.map((t) => [t.name, t]));
    for (const expectedName of [
      "claude_open_console",
      "claude_list_sessions",
      "claude_list_models",
      "claude_get_transcript",
      "claude_send_prompt",
      "claude_poll_events",
      "claude_stop_session",
    ]) {
      assert.ok(byName.has(expectedName), `Missing tool: ${expectedName}`);
    }

    const openConsole = byName.get("claude_open_console")!;
    const openMeta = openConsole._meta as Record<string, unknown>;
    assert.equal((openMeta?.ui as { resourceUri?: string })?.resourceUri, "ui://claude-remote/console.html");
    const entrypoints = (openMeta?.["com.google.antigravity/ui"] as { entrypoints?: Array<{ type: string }> })
      ?.entrypoints;
    assert.ok(entrypoints?.some((e) => e.type === "aux_pane"));
    assert.ok(entrypoints?.some((e) => e.type === "global"));

    const pollTool = byName.get("claude_poll_events")!;
    const pollVis = (pollTool._meta?.ui as { visibility?: string[] })?.visibility;
    assert.deepEqual(pollVis, ["app"]);

    // Verify ui://claude-remote/console.html resource
    const resList = await client.listResources();
    const uiRes = resList.resources.find((r) => r.uri === "ui://claude-remote/console.html");
    assert.ok(uiRes, "Missing ui://claude-remote/console.html in resources/list");

    const readRes = await client.readResource({ uri: "ui://claude-remote/console.html" });
    assert.equal(readRes.contents.length, 1);
    const content = readRes.contents[0] as { mimeType?: string; text?: string; _meta?: { ui?: { prefersBorder?: boolean } } };
    assert.equal(content.mimeType, "text/html;profile=mcp-app");
    assert.equal(content._meta?.ui?.prefersBorder, false);
    assert.ok(content.text && content.text.includes("Claude Remote Control Console"));
    assert.ok(!content.text.includes("<script src="), "UI HTML must be single-file without external script tags");
    assert.ok(
      content.text.includes("<style") && content.text.includes(".console-shell"),
      "UI HTML must inline compiled CSS styles",
    );
    assert.ok(
      !/<link\b[^>]*rel=["']stylesheet["']/i.test(content.text),
      "UI HTML must not contain external stylesheet links",
    );

    // Verify claude_open_console works with {} (entrypoint launch)
    const openCall = await client.callTool({ name: "claude_open_console", arguments: {} });
    assert.ok(openCall.structuredContent);
    assert.ok(Array.isArray((openCall.structuredContent as { sessions?: unknown[] }).sessions));

    // Verify claude_list_models returns live Claude models from local CLI
    const modelsCall = await client.callTool({ name: "claude_list_models", arguments: {} });
    const modelsContent = modelsCall.structuredContent as {
      source?: string;
      models?: Array<{ value?: string; displayName?: string }>;
    };
    assert.ok(modelsContent, "claude_list_models must return structuredContent");
    assert.ok(Array.isArray(modelsContent.models) && modelsContent.models.length > 0);
    assert.equal(modelsContent.source, "claude_cli");
    assert.ok(modelsContent.models.every((m) => Boolean(m.value) && Boolean(m.displayName)));
  } finally {
    await client.close();
  }
}

test("Built dist/server.js responds cleanly to MCP stdio protocol from arbitrary cwd", async () => {
  const repoDistServer = path.resolve(process.cwd(), "dist/server.js");
  await verifyServerBundle(repoDistServer);
});

test("Installed ~/.gemini/config/plugins/claude-bridge/dist/server.js responds cleanly to MCP stdio protocol", async () => {
  const installedServer = path.join(
    os.homedir(),
    ".gemini",
    "config",
    "plugins",
    "claude-bridge",
    "dist",
    "server.js",
  );
  await verifyServerBundle(installedServer);
});

test("Real claude --version CLI smoke check", async () => {
  const { stdout } = await execFileAsync("claude", ["--version"], { timeout: 5000 });
  assert.ok(stdout.trim().length > 0);
});
