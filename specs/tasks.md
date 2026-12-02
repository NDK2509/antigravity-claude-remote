# Task Breakdown: `claude-bridge`

## Phase 1: Project Setup & Core MCP Server (M1)

| ID | Task | Priority | Depends On | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **TASK-001** | Initialize TypeScript Node.js package with `@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`, `zod`, and build tooling (`tsup` or `tsc` + `vite` for UI). | P0 | — | `npm run build` produces runnable `dist/server.js` and bundled single-file `dist/ui/console.html`. |
| **TASK-002** | Implement **Session Discovery** (`SessionDiscovery` module) wrapping `claude agents --json --all` with fallback/enrichment from `~/.claude/sessions/*.json` and `~/.claude/projects/*`. | P0 | TASK-001 | Returns normalized list of sessions (`sessionId`, `name`, `cwd`, `status`, `waitingFor`, `kind`, `startedAt`, `transcriptPath`) in < 300ms. |
| **TASK-003** | Implement **JSONL Transcript Reader** (`TranscriptReader` module) to tail and parse `~/.claude/projects/<slug>/<sessionId>.jsonl` into structured turns (user, assistant, tool_use, tool_result). | P0 | TASK-001 | Supports `limit` and `beforeLine` pagination from tail; truncates individual tool outputs > 4 KB; handles missing/empty files gracefully. |
| **TASK-004** | Implement **Claude Process Manager** (`ClaudeProcessManager` module) managing `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`. | P0 | TASK-001 | Spawns new or `--resume`/`--fork-session` processes in validated `cwd`; writes NDJSON user messages to `stdin`; parses `stdout` NDJSON into a per-session ring buffer with monotonic event cursors. |
| **TASK-005** | Implement **Process Lifecycle & Cleanup** (graceful `SIGINT` stop, idle timeout / orphan cleanup on MCP server `SIGTERM`/`stdin` close). | P0 | TASK-004 | Stopping a session sends `SIGINT` and preserves `.jsonl` transcript; closing Antigravity cleanly terminates managed child processes. |
| **TASK-006** | Register **MCP Tools** (`claude_list_sessions`, `claude_get_transcript`, `claude_send_prompt`, `claude_poll_events`, `claude_stop_session`, `claude_open_console`) with appropriate `visibility` metadata. | P0 | TASK-002, TASK-003, TASK-004 | All tools validate inputs with `zod`, return both `content` (text) and `structuredContent` (JSON), and respect the 1 MiB trajectory cap. |

---

## Phase 2: Remote Control Console UI — MCP App (M2)

| ID | Task | Priority | Depends On | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **TASK-007** | Implement `ui://claude-remote/console.html` resource handler serving the single-file HTML bundle with MIME type `text/html;profile=mcp-app`. | P0 | TASK-001 | Antigravity loads the iframe in `aux_pane`, `global` sidebar, and inline chat without CSP errors. |
| **TASK-008** | Build **Session List Sidebar/Header** in the MCP App UI showing active, waiting, idle, and recent sessions grouped by `cwd`, with status badges and "+ New Session" action. | P0 | TASK-006, TASK-007 | Clicking a session loads its transcript via `claude_get_transcript`; auto-refreshes session list every 3s. |
| **TASK-009** | Build **Live Transcript & Streaming View** rendering user messages, assistant markdown/deltas, collapsible tool-call cards, and `claude_poll_events` incremental updates. | P0 | TASK-004, TASK-008 | Streaming deltas appear in < 500ms; auto-scrolls when at bottom without hijacking manual scrollback. |
| **TASK-010** | Build **Command Bar** with prompt input, permission mode selector (`acceptEdits`, `plan`, `default`, `bypassPermissions`), **Resume vs. Fork** toggle (for active interactive sessions), and **Stop** button. | P0 | TASK-006, TASK-009 | User can send follow-up prompts, switch permission modes for new turns, fork an interactive session, or interrupt a running turn. |
| **TASK-011** | Add **"Send to Antigravity"** bridge action in the UI using MCP Apps `sendMessage` / context attachment so the user can hand a Claude result back to the Antigravity conversation. | P1 | TASK-009 | Clicking "Summarize in Antigravity" posts the selected Claude output into the active Antigravity chat. |

---

## Phase 3: Antigravity Plugin Packaging & Skill (M3)

| ID | Task | Priority | Depends On | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **TASK-012** | Create plugin manifest (`plugin.json`), `mcp_config.json`, and SVG logo (`assets/logo.svg`). | P0 | TASK-001 | `GetAllPlugins` discovers `claude-bridge` with 0 errors; MCP server starts cleanly on plugin enable. |
| **TASK-013** | Author `skills/claude-remote/SKILL.md` teaching the Antigravity agent when and how to list, inspect, delegate to, and open the console for Claude sessions. | P0 | TASK-006 | Asking Antigravity *"check my Claude sessions"* or *"ask Claude in customer-app to run tests"* uses the right tools cleanly. |

---

## Phase 4: Verification, Hardening & Optional Hooks (M4)

| ID | Task | Priority | Depends On | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **TASK-014** | Write integration tests for `SessionDiscovery`, `TranscriptReader`, and `ClaudeProcessManager` (using mock NDJSON stream + real `claude --version` smoke check). | P1 | TASK-006 | `npm test` passes all unit and integration tests. |
| **TASK-015** | *(Optional V1.1)* Add Claude Code hook script (`Notification` / `Stop`) that posts to Antigravity `ConversationService` (`CreateConversation`) when a background Claude session needs attention. | P2 | TASK-012 | Triggering a Claude `Notification` hook creates or updates a tagged Antigravity notification conversation. |
