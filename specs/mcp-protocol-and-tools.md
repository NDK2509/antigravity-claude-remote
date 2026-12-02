# Specification: MCP Protocol, Tools & Claude Process Manager

## 1. MCP Server Transport & Packaging

- **Transport**: `stdio` (JSON-RPC 2.0) launched by Antigravity from `mcp_config.json`:
  ```json
  {
    "mcpServers": {
      "claude-bridge": {
        "command": "node",
        "args": ["dist/server.js"]
      }
    }
  }
  ```
- **UI Resource**:
  - URI: `ui://claude-remote/console.html`
  - MIME Type: `text/html;profile=mcp-app`
  - `_meta.ui`: `{"prefersBorder": false}`

---

## 2. MCP Tool Definitions

### 2.1 `claude_open_console`
- **Visibility**: `["model", "app"]` (default)
- **Entrypoints** (`_meta["com.google.antigravity/ui"].entrypoints`):
  - `{"type": "aux_pane", "title": "Claude Remote"}`
  - `{"type": "global", "title": "Claude Remote"}`
- **Input Schema**: `{ sessionId?: string, cwd?: string }` (all optional — entrypoint launches pass `{}`).
- **Behavior**: Returns initial session list + selected session (if provided) in `structuredContent` and opens/updates the Remote Control Console UI.

### 2.2 `claude_list_sessions`
- **Visibility**: `["model", "app"]`
- **Input Schema**:
  - `cwd?: string` — Filter sessions by working directory prefix.
  - `includeCompleted?: boolean` — Pass `--all` to `claude agents --json` (default `true`).
- **Behavior**: Executes `claude agents --json [--all]`, enriches with transcript path existence/size from `~/.claude/projects/`, and returns `{ sessions: SessionSummary[] }`.

### 2.3 `claude_get_transcript`
- **Visibility**: `["model", "app"]`
- **Input Schema**:
  - `sessionId: string` (required)
  - `cwd?: string` (optional hint to locate project slug faster)
  - `limit?: number` (default `50`, max `200`)
  - `beforeLine?: number` (for pagination)
- **Behavior**: Reads the `.jsonl` transcript from tail, normalizes entries into `{ id, role, timestamp, text, toolCalls[], isTruncated }`, and caps total payload well below 512 KB.

### 2.4 `claude_send_prompt`
- **Visibility**: `["model", "app"]`
- **Input Schema**:
  - `prompt: string` (required)
  - `sessionId?: string` — Omit to start a new session.
  - `cwd: string` (required when `sessionId` is omitted; otherwise inferred from session)
  - `forkSession?: boolean` — Pass `--fork-session` when resuming an active interactive session.
  - `permissionMode?: "acceptEdits" | "plan" | "default" | "bypassPermissions"` (default `"acceptEdits"`)
  - `waitForCompletion?: boolean` (default `true` when called by `model`, `false` when called by `app` UI)
- **Behavior**:
  - Starts or reuses a managed `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages` child process.
  - Writes `{"type":"user","message":{"role":"user","content":prompt}}` NDJSON line to `stdin`.
  - If `waitForCompletion` is `false`, returns immediately with `{ sessionId, status: "running", cursor }`.
  - If `waitForCompletion` is `true`, awaits the turn's `result` event (with a configurable timeout) and returns `{ sessionId, resultText, costUsd, durationMs, status }`.

### 2.5 `claude_poll_events`
- **Visibility**: `["app"]` (hidden from model so UI polling never consumes LLM tokens)
- **Input Schema**:
  - `sessionId: string` (required)
  - `cursor?: number` (default `0`)
- **Behavior**: Returns buffered NDJSON events since `cursor`, the new `nextCursor`, and current process `status` (`running` | `idle` | `stopped` | `error`).

### 2.6 `claude_stop_session`
- **Visibility**: `["model", "app"]`
- **Input Schema**:
  - `sessionId: string` (required)
- **Behavior**: Sends `SIGINT` to the managed child process (or `claude stop <id>` if backgrounded via `--bg`), waits up to 3s, then `SIGTERM` if needed.

---

## 3. Security & Guardrails

1. **Directory Validation**: `cwd` must exist on disk and resolve cleanly (`fs.realpathSync`) before spawning `claude`.
2. **No Secret Leakage**: Never serialize `process.env` or `~/.claude/` credentials into tool responses.
3. **Bounded Buffers**: Per-session in-memory event ring buffer capped at 2,000 events; individual tool output strings truncated to 4,096 chars in transcript/event responses.
