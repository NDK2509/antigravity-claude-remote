# Antigravity ↔ Claude Session Remote Control

This folder documents the architecture, technology choices, protocols, and operational flows for connecting an **Antigravity** session with **Claude Code** sessions so you can remotely monitor and control Claude sessions directly from Antigravity.

## Documents

- [architecture.md](./architecture.md) — Technology selection, protocol comparison, system architecture, data flows, and security model.
- [../specs/README.md](../specs/README.md) — Implementation specifications, task breakdown, MCP tool schemas, and UI console spec.

## Chosen Stack Summary

| Layer | Choice | Why |
| :--- | :--- | :--- |
| **Bridge Integration** | **Antigravity Plugin + MCP Server** | Native Antigravity extension model (`plugin.json` + `mcp_config.json`), zero-config for the user once enabled. |
| **Remote Control UI** | **Antigravity MCP App (SEP-1865)** | Renders an interactive Remote Control Console in Antigravity's side pane (`aux_pane`), sidebar (`global`), or inline in chat via `ui://` resource. |
| **Claude Discovery** | **`claude agents --json` + `~/.claude/projects/<slug>/<id>.jsonl`** | Official documented CLI command for listing active/waiting/idle sessions + local JSONL transcripts for history/live tailing. |
| **Claude Execution & Control** | **`claude -p --input-format stream-json --output-format stream-json --resume <id>`** (and `--bg` / `stop`) | Bidirectional NDJSON over `stdio` for real-time prompt injection, streaming deltas, tool-use events, and session resumption. |
| **Runtime & Language** | **TypeScript / Node.js** (`@modelcontextprotocol/sdk` + `@modelcontextprotocol/ext-apps`) | Matches both Antigravity's MCP Apps SDK (`@modelcontextprotocol/ext-apps`) and Claude's ecosystem; single-process stdio MCP server. |
| **Antigravity Callback (Optional)** | **`ConversationService` (Connect HTTP+JSON)** + Claude Hooks | Allows Claude session events (e.g., `waitingFor: "input needed"` or task completion) to trigger or notify an Antigravity conversation. |
