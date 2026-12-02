---
name: claude-remote
description: >-
  Discover, inspect, and remote-control local Claude Code sessions from Antigravity.
  Use when the user asks to check Claude sessions, read a Claude transcript, send a
  prompt or task to Claude, stop a Claude session, or open the Claude Remote Control Console.
---

# Claude Remote Control (`claude-bridge`)

Use the `claude-bridge` MCP tools to collaborate with and remote-control local **Claude Code** sessions running on the user's machine.

## Available Tools

| Tool | Purpose |
| :--- | :--- |
| `claude_list_sessions` | Discover active, waiting, idle, and recent Claude Code sessions (`sessionId`, `name`, `cwd`, `status`, `waitingFor`, `kind`). |
| `claude_list_models` | Fetch all available Claude model versions and aliases from the local Claude Code CLI (`forceRefresh`). |
| `claude_get_transcript` | Tail-read normalized turns and tool calls from a session's `.jsonl` transcript (`limit`, `beforeLine`). |
| `claude_send_prompt` | Start a new headless Claude session or send a prompt to an existing session (`sessionId`, `cwd`, `permissionMode`, `model`, `forkSession`, `waitForCompletion`). |
| `claude_stop_session` | Gracefully interrupt a running Claude session (`SIGINT` -> `SIGTERM`) while keeping its `.jsonl` transcript intact. |
| `claude_open_console` | Open or update the interactive **Claude Remote Control Console** UI (`aux_pane` or `global`) for live streaming and manual prompting. |

## Recommended Workflows

### 1. Checking Status / Finding a Session
1. Call `claude_list_sessions` (optionally passing `cwd` to filter to the active workspace).
2. Summarize active (`running`), blocked (`waiting` + `waitingFor`), `idle`, and recent `stopped` sessions concisely by workspace.

### 2. Inspecting Progress
1. Call `claude_get_transcript(sessionId, limit: 20)` to see the latest turns and tool calls without flooding context.
2. Use `beforeLine` only if you need earlier context.

### 3. Delegating Work to Claude
1. Verify the target `sessionId` (if continuing) or `cwd` (if starting a new session) via `claude_list_sessions`.
2. If the target session has `kind: "interactive"` and is currently open (`status !== "stopped"`), prefer `forkSession: true` so the remote turn branches cleanly without colliding with the interactive terminal, unless the user explicitly asks to resume in-place.
3. Choose the least-privileged `permissionMode` needed:
   - `"plan"` for read-only analysis, code review, or planning.
   - `"acceptEdits"` (default) for implementation or test-fixing tasks.
   - `"bypassPermissions"` ONLY if the user explicitly asks for unattended execution in a trusted repo.
4. Keep `waitForCompletion: true` (the default) when you need Claude's response to report back to the user.

### 4. Visual Live Monitoring
- Whenever the user asks to watch Claude live, monitor output, or control Claude visually, call `claude_open_console` (passing `sessionId` and/or `cwd` if known).
- The Remote Control Console streams live events internally without consuming Antigravity LLM tokens.
