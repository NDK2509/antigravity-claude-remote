# Specifications: `claude-bridge` (Antigravity ↔ Claude Remote Control)

This directory contains the engineering specifications and task breakdown for building the **`claude-bridge`** Antigravity plugin, which enables remote monitoring and control of local Claude Code sessions from Antigravity.

## Spec Index

| Document | Purpose |
| :--- | :--- |
| [tasks.md](./tasks.md) | Phased implementation task breakdown (`TASK-001`–`TASK-015`), dependencies, and acceptance criteria. |
| [mcp-protocol-and-tools.md](./mcp-protocol-and-tools.md) | MCP server tool contracts, visibility rules (`model` vs `app`), and `stream-json` process management spec. |
| [ui-remote-console.md](./ui-remote-console.md) | MCP App (SEP-1865) Remote Control Console UI layout, state machine, and Antigravity host integration. |

## Milestones

- **M1 — Headless Bridge (Backend)**: MCP server in TypeScript can list Claude sessions, read JSONL transcripts, spawn/resume `claude -p --input-format stream-json --output-format stream-json`, and stop sessions.
- **M2 — Remote Control Console (UI)**: MCP App renders in Antigravity's side pane (`aux_pane`) and sidebar (`global`), displaying live streaming output and allowing prompt submission without burning LLM tokens.
- **M3 — Plugin & Agent Skill**: Packaged as an Antigravity plugin (`plugin.json`, `mcp_config.json`, `skills/claude-remote/SKILL.md`) so the Antigravity agent can also drive Claude sessions conversationally.
- **M4 — Reverse Notifications (Optional/V1.1)**: Claude Code hooks notify Antigravity via `ConversationService` when a background/remote Claude session finishes or needs input.
