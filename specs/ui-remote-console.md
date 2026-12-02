# Specification: Remote Control Console UI (`ui://claude-remote/console.html`)

## 1. Host Integration (Antigravity MCP App)

- **SDK**: `@modelcontextprotocol/ext-apps`
- **Entrypoints**:
  - **Side Pane (`aux_pane`)**: Primary workspace view alongside the Antigravity chat.
  - **Sidebar (`global`)**: Full-page mission control view across all Claude sessions.
- **Theme**: Inherits Antigravity host CSS variables/theme context via `ext-apps` host context notifications (supports both light and dark modes).

---

## 2. Layout & Components

```text
+-------------------------------------------------------------------+
| [Session Selector v]  cwd: /path/to/repo   [Status: Running] [Stop]|
+-------------------------------------------------------------------+
|                                                                   |
|  [User] Refactor auth middleware to validate JWT expiry           |
|                                                                   |
|  [Claude] Inspecting src/auth/middleware.ts...                    |
|   > Tool: Read(src/auth/middleware.ts) [collapsed]                |
|   > Tool: Edit(src/auth/middleware.ts) [collapsed]                |
|   Streaming response text...                                      |
|                                                                   |
+-------------------------------------------------------------------+
| Mode: [acceptEdits v]  [ ] Fork session   [Send to Antigravity]   |
| [ Type a prompt for Claude...                          ] [ Send ] |
+-------------------------------------------------------------------+
```

### 2.1 Top Bar
- **Session Picker**: Dropdown/drawer listing sessions from `claude_list_sessions`, grouped by `cwd`, with status indicators:
  - Green dot: `running`
  - Amber dot: `waiting` (`waitingFor` tooltip)
  - Gray dot: `idle` / `stopped`
- **"+ New Session"**: Prompts for `cwd` (defaults to current workspace) and initial prompt.
- **Stop Button**: Enabled when the selected session is actively running; calls `claude_stop_session`.

### 2.2 Transcript & Live Stream Pane
- Initial load calls `claude_get_transcript(sessionId, limit: 50)` with a **"Load earlier messages"** button at the top.
- While a turn is running, polls `claude_poll_events(sessionId, cursor)` every `400ms`:
  - Appends streaming text deltas into the active assistant bubble.
  - Renders tool calls as compact, collapsible cards (`Read`, `Edit`, `Bash`, etc.) showing tool name and truncated summary.
- Stops polling automatically when the turn completes (`result` event) or the user switches sessions.

### 2.3 Command Bar
- **Prompt Input**: Multi-line textarea (`Enter` to send, `Shift+Enter` for newline).
- **Permission Mode Selector**: `acceptEdits` (default), `plan`, `default`, `bypassPermissions`.
- **Fork vs. Resume Toggle**: Shown automatically when the selected session has `kind === "interactive"` so the user can choose whether to fork (`--fork-session`) or resume directly.
- **"Send to Antigravity" Action**: Uses the MCP Apps host bridge to insert a concise summary of the latest Claude output into the active Antigravity conversation.
