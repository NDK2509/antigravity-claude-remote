import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { ModelDiscovery } from "./discovery/ModelDiscovery.js";
import { SessionDiscovery } from "./discovery/SessionDiscovery.js";
import { ClaudeProcessManager } from "./process/ClaudeProcessManager.js";
import { TranscriptReader } from "./transcript/TranscriptReader.js";
import type { ListModelsResult, SessionSummary, TranscriptResponse } from "./types.js";

export const UI_RESOURCE_URI = "ui://claude-remote/console.html";

export interface BridgeDependencies {
  discovery?: SessionDiscovery;
  modelDiscovery?: ModelDiscovery;
  processManager?: ClaudeProcessManager;
  transcriptReader?: TranscriptReader;
  uiHtmlPath?: string;
}

export interface BridgeServerHandle {
  server: McpServer;
  discovery: SessionDiscovery;
  modelDiscovery: ModelDiscovery;
  processManager: ClaudeProcessManager;
  transcriptReader: TranscriptReader;
  shutdown: () => Promise<void>;
}

export function resolveDefaultUiHtmlPath(): string {
  if (process.env.CLAUDE_BRIDGE_UI_HTML) {
    return process.env.CLAUDE_BRIDGE_UI_HTML;
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const distSibling = path.resolve(currentDir, "ui/console.html");
  if (fs.existsSync(distSibling)) {
    return distSibling;
  }
  const repoDist = path.resolve(currentDir, "../dist/ui/console.html");
  if (fs.existsSync(repoDist)) {
    return repoDist;
  }
  return distSibling;
}

function formatSessionListText(sessions: SessionSummary[]): string {
  if (sessions.length === 0) {
    return "No Claude Code sessions found.";
  }
  return sessions
    .map((s) => {
      const waitPart = s.waitingFor ? ` (waiting: ${s.waitingFor})` : "";
      return `- [${s.status}] ${s.name} (${s.sessionId}) — ${s.cwd || "<unknown cwd>"} [${s.kind}]${waitPart}`;
    })
    .join("\n");
}

function formatTranscriptText(resp: TranscriptResponse): string {
  if (resp.turns.length === 0) {
    return `No transcript entries found for session ${resp.sessionId}.`;
  }
  const lines = resp.turns.map((turn) => {
    const tools =
      turn.toolCalls.length > 0
        ? ` [tools: ${turn.toolCalls.map((t) => t.name).join(", ")}]`
        : "";
    const preview =
      turn.text.length > 300 ? turn.text.slice(0, 300) + "..." : turn.text;
    return `[${turn.role}]${tools} ${preview}`;
  });
  if (resp.hasMore) {
    lines.unshift(`... earlier turns available (beforeLine=${resp.nextBeforeLine})`);
  }
  return lines.join("\n");
}

function formatModelsText(res: ListModelsResult): string {
  const header = `Available Claude models (${res.models.length}, source=${res.source}):`;
  const lines = res.models.map((m) => {
    const idNote =
      m.resolvedModel && m.resolvedModel !== m.value
        ? `${m.value} -> ${m.resolvedModel}`
        : m.value;
    const desc = m.description ? ` — ${m.description}` : "";
    return `- ${m.displayName} (${idNote})${desc}`;
  });
  return [header, ...lines].join("\n");
}

export function createBridgeServer(deps: BridgeDependencies = {}): BridgeServerHandle {
  let processManager: ClaudeProcessManager;
  const discovery =
    deps.discovery ??
    new SessionDiscovery({
      managedSessionsProvider: () => processManager.getManagedSessions(),
    });
  const modelDiscovery = deps.modelDiscovery ?? new ModelDiscovery();

  processManager =
    deps.processManager ??
    new ClaudeProcessManager({
      cwdResolver: async (sessionId) => {
        const found = await discovery.findSessionById(sessionId);
        return found?.cwd || undefined;
      },
    });

  const transcriptReader =
    deps.transcriptReader ??
    new TranscriptReader((sessionId, cwdHint) =>
      discovery.resolveTranscriptPath(sessionId, cwdHint),
    );

  const uiHtmlPath = deps.uiHtmlPath ?? resolveDefaultUiHtmlPath();

  const server = new McpServer(
    {
      name: "claude-bridge",
      version: "0.1.0",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );

  // Register MCP App UI resource (ui://claude-remote/console.html)
  registerAppResource(
    server,
    "Claude Remote Control Console",
    UI_RESOURCE_URI,
    {
      description: "Interactive Remote Control Console for local Claude Code sessions",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      let html: string;
      try {
        html = fs.readFileSync(uiHtmlPath, "utf8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        html = `<!doctype html><html><body><pre>Failed to load console UI bundle at ${uiHtmlPath}: ${msg}</pre></body></html>`;
      }
      return {
        contents: [
          {
            uri: UI_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    },
  );

  // 1. claude_open_console
  registerAppTool(
    server,
    "claude_open_console",
    {
      title: "Claude Remote",
      description:
        "Open or update the Claude Remote Control Console UI to monitor and control local Claude Code sessions.",
      inputSchema: {
        sessionId: z.string().optional().describe("Optional Claude session ID to select initially"),
        cwd: z.string().optional().describe("Optional workspace directory filter/default"),
      },
      _meta: {
        ui: {
          resourceUri: UI_RESOURCE_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Claude Remote" },
            { type: "global", title: "Claude Remote" },
          ],
        },
      },
    },
    async (args) => {
      const sessions = await discovery.listSessions({
        cwd: args.cwd,
        includeCompleted: true,
      });
      const selectedSessionId =
        args.sessionId ??
        sessions.find((s) => s.status === "running" || s.status === "waiting")?.sessionId ??
        sessions[0]?.sessionId;

      const cachedModels = modelDiscovery.getCachedModels();
      const payload = {
        sessions,
        selectedSessionId: selectedSessionId ?? null,
        requestedCwd: args.cwd ?? null,
        ...(cachedModels ? { models: cachedModels.models } : {}),
      };

      return {
        content: [
          {
            type: "text",
            text: `Claude Remote Control Console ready (${sessions.length} session(s)).\n${formatSessionListText(sessions)}`,
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // 2. claude_list_sessions
  server.registerTool(
    "claude_list_sessions",
    {
      title: "List Claude Sessions",
      description:
        "Discover active, waiting, idle, and recent Claude Code sessions across local workspaces.",
      inputSchema: {
        cwd: z.string().optional().describe("Filter sessions by workspace directory prefix"),
        includeCompleted: z
          .boolean()
          .optional()
          .describe("Include completed/stopped sessions (default true)"),
      },
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
    async (args) => {
      const sessions = await discovery.listSessions({
        cwd: args.cwd,
        includeCompleted: args.includeCompleted ?? true,
      });

      return {
        content: [
          {
            type: "text",
            text: formatSessionListText(sessions),
          },
        ],
        structuredContent: { sessions } as unknown as Record<string, unknown>,
      };
    },
  );

  // 3. claude_get_transcript
  server.registerTool(
    "claude_get_transcript",
    {
      title: "Get Claude Transcript",
      description:
        "Read normalized conversation turns and tool calls from a Claude session's JSONL transcript.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Claude session ID"),
        cwd: z.string().optional().describe("Optional working directory hint"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Maximum number of turns from tail (default 50, max 200)"),
        beforeLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Read turns strictly before this 1-based line number for pagination"),
      },
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
    async (args) => {
      const transcript = transcriptReader.readTranscript({
        sessionId: args.sessionId,
        cwd: args.cwd,
        limit: args.limit,
        beforeLine: args.beforeLine,
      });

      return {
        content: [
          {
            type: "text",
            text: formatTranscriptText(transcript),
          },
        ],
        structuredContent: transcript as unknown as Record<string, unknown>,
      };
    },
  );

  // 4. claude_send_prompt
  server.registerTool(
    "claude_send_prompt",
    {
      title: "Send Prompt to Claude",
      description:
        "Send a prompt to a new or existing Claude Code session over headless stream-json. Defaults to waitForCompletion=true when omitted.",
      inputSchema: {
        prompt: z.string().min(1).describe("Instruction or follow-up message for Claude"),
        sessionId: z
          .string()
          .optional()
          .describe("Existing Claude session ID to resume/continue; omit to start a new session"),
        cwd: z
          .string()
          .optional()
          .describe("Working directory (required when sessionId is omitted)"),
        forkSession: z
          .boolean()
          .optional()
          .describe("Pass --fork-session when resuming an active interactive session"),
        permissionMode: z
          .enum(["acceptEdits", "plan", "default", "bypassPermissions"])
          .optional()
          .describe("Claude Code permission mode (default acceptEdits)"),
        model: z
          .string()
          .max(128)
          .optional()
          .describe(
            "Optional Claude model alias (e.g. 'sonnet', 'opus', 'haiku', 'fable') or full model name; omit or pass 'default' for Claude's default model",
          ),
        waitForCompletion: z
          .boolean()
          .optional()
          .describe("Await turn result (default true for model callers; pass false from UI)"),
      },
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
    async (args) => {
      try {
        const result = await processManager.sendPrompt({
          prompt: args.prompt,
          sessionId: args.sessionId,
          cwd: args.cwd,
          forkSession: args.forkSession,
          permissionMode: args.permissionMode,
          model: args.model,
          waitForCompletion: args.waitForCompletion ?? true,
        });

        const text =
          result.resultText !== undefined
            ? `Claude (${result.sessionId}) [${result.status}]:\n${result.resultText}`
            : `Prompt dispatched to Claude session ${result.sessionId} (status=${result.status}, cursor=${result.cursor}).`;

        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to send prompt to Claude: ${message}` }],
          structuredContent: { error: message },
        };
      }
    },
  );

  // 5. claude_poll_events (app-only visibility)
  registerAppTool(
    server,
    "claude_poll_events",
    {
      title: "Poll Claude Events",
      description: "Poll buffered NDJSON streaming events for a managed Claude session.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Claude session ID"),
        cursor: z.number().int().min(0).optional().describe("Last seen event cursor (default 0)"),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args) => {
      const polled = processManager.pollEvents(args.sessionId, args.cursor ?? 0);
      return {
        content: [
          {
            type: "text",
            text: `Polled ${polled.events.length} event(s) for ${polled.sessionId} (status=${polled.status}, nextCursor=${polled.nextCursor}).`,
          },
        ],
        structuredContent: polled as unknown as Record<string, unknown>,
      };
    },
  );

  // 6. claude_stop_session
  server.registerTool(
    "claude_stop_session",
    {
      title: "Stop Claude Session",
      description:
        "Gracefully interrupt/stop a running Claude session (SIGINT -> SIGTERM) while preserving its transcript.",
      inputSchema: {
        sessionId: z.string().min(1).describe("Claude session ID to stop"),
      },
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
    async (args) => {
      const stopped = await processManager.stopSession(args.sessionId);
      return {
        content: [{ type: "text", text: stopped.message }],
        structuredContent: stopped as unknown as Record<string, unknown>,
      };
    },
  );

  // 7. claude_list_models
  server.registerTool(
    "claude_list_models",
    {
      title: "List Claude Models",
      description:
        "Fetch all available Claude model versions from the local Claude Code CLI (matching Claude Desktop / Claude Code).",
      inputSchema: {
        forceRefresh: z
          .boolean()
          .optional()
          .describe("Bypass cache and re-query Claude CLI (default false)"),
      },
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
    async (args) => {
      const res = await modelDiscovery.listModels({ forceRefresh: args.forceRefresh });
      return {
        content: [{ type: "text", text: formatModelsText(res) }],
        structuredContent: res as unknown as Record<string, unknown>,
      };
    },
  );

  return {
    server,
    discovery,
    modelDiscovery,
    processManager,
    transcriptReader,
    shutdown: () => processManager.shutdown(),
  };
}
