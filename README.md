# antigravity-claude-friendship

Local-first **Antigravity** plugin and MCP App (`claude-bridge`) for discovering, monitoring, and remote-controlling local **Claude Code** sessions directly from Antigravity—either conversationally through the Antigravity agent or visually via the embedded **Claude Remote Control Console**.

Everything runs locally over MCP `stdio` and Claude Code's headless `stream-json` NDJSON protocol, with no cloud relay or open network ports.

---

## Plugins Included

### 1. `claude-bridge` ("Claude Bridge") — [`plugin/`](./plugin/plugin.json)

The main installable Antigravity plugin (`version 0.1.0`), bundling:

- **MCP Server (`dist/server.js`)**: Node.js ESM server configured in [`plugin/mcp_config.json`](./plugin/mcp_config.json) (`node ${PLUGIN_ROOT}/dist/server.js`) exposing 7 tools for session discovery, model listing, transcript reading, headless prompting, event polling, stopping, and console launching.
- **Remote Control Console UI (`ui://claude-remote/console.html` → `dist/ui/console.html`)**: Interactive MCP App (SEP-1865) rendered in Antigravity's side pane (`aux_pane`), global sidebar (`global`), or inline in chat:
  - Session discovery with search (`⌘K`) and status filters (`All`, `Active`, `Waiting`)
  - Paginated `.jsonl` transcript viewer
  - Live NDJSON streaming via app-only `claude_poll_events` polling (consumes zero Antigravity LLM tokens on UI refreshes)
  - Per-turn permission mode (`acceptEdits`, `plan`, `default`, `bypassPermissions`) and model selection
  - **Fork** toggle (`--fork-session`) when targeting an open interactive session to avoid colliding with a running terminal TUI
  - New session launcher modal, **Send to Antigravity** button, and graceful **Stop** (`SIGINT` → `SIGTERM`)
- **Agent Skill ([`plugin/skills/claude-remote/SKILL.md`](./plugin/skills/claude-remote/SKILL.md))**: Instructs the Antigravity agent on checking Claude sessions, inspecting transcripts, delegating tasks safely, and opening the console.
- **Optional Notification Hook ([`plugin/hooks/notify-antigravity.sh`](./plugin/hooks/notify-antigravity.sh))**: Forwards Claude Code `Notification` / `Stop` hook JSON payloads to Antigravity's local `ConversationService` (`CreateConversation`) when `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` are set (exits `0` silently otherwise).

### 2. Workspace Development Plugins — `.agents/plugins/`

These plugins live inside the repository for developing `claude-bridge` itself and are automatically discovered by Antigravity when you open this workspace (no build step required):

- **`developer` ("Senior Developer")** — [`.agents/plugins/developer/plugin.json`](./.agents/plugins/developer/plugin.json): Subagent plugin for implementing, testing, and packaging `claude-bridge` from `docs/` and `specs/`.
- **`senior-ba` ("Senior Business Analyst")** — [`.agents/plugins/senior-ba/plugin.json`](./.agents/plugins/senior-ba/plugin.json): Subagent plugin for analyzing ideas, identifying gaps and risks, and writing requirements documentation to `docs/`.

---

## Prerequisites

- **Node.js 20+** and `npm`
- **Claude Code CLI (`claude`)** installed and authenticated on your `PATH`
- **Antigravity** installed locally

---

## Build & Install (`claude-bridge`)

### 1. Install dependencies & build

```bash
npm install
npm run build
```

`npm run build` runs two steps:
- `npm run build:ui` — bundles [`ui/console.html`](./ui/console.html) into a single-file MCP App artifact at `dist/ui/console.html` via Vite (`vite-plugin-singlefile`).
- `npm run build:server` — bundles [`src/server.ts`](./src/server.ts) with `esbuild` (ESM, `node20`) to `dist/server.js`.

### 2. Typecheck & run tests

```bash
npm run typecheck
npm test
```

### 3. Install the plugin into Antigravity

**Global user install (default):**

```bash
npm run install:plugin
```

This runs [`scripts/install-plugin.mjs`](./scripts/install-plugin.mjs), which copies `dist/`, `plugin/plugin.json`, `plugin/mcp_config.json`, `plugin/skills/`, `plugin/assets/`, and `plugin/hooks/` (setting executable permissions on `.sh` files) into:

```text
~/.gemini/config/plugins/claude-bridge
```

**Custom or workspace-scoped install path:**

Set `CLAUDE_BRIDGE_PLUGIN_DIR` to override the destination directory—for example, to install into this workspace's `.agents/plugins/` directory:

```bash
CLAUDE_BRIDGE_PLUGIN_DIR=.agents/plugins/claude-bridge npm run install:plugin
```

### 4. All-in-one rebuild, test, reinstall & MCP refresh

When iterating on the plugin, run:

```bash
npm run reinstall
```

This executes [`scripts/build-and-reinstall.sh`](./scripts/build-and-reinstall.sh), which:
1. Runs `npm run typecheck`
2. Runs `npm run build`
3. Runs `node scripts/install-plugin.mjs`
4. Runs `npm test` (pass `--skip-test` directly to the script to skip: `bash scripts/build-and-reinstall.sh --skip-test`)
5. If `ANTIGRAVITY_CSRF_TOKEN` is set, calls `RefreshMcpServers` against `ANTIGRAVITY_LS_ADDRESS` (default `localhost:5387`) for `claude-bridge_claude-bridge`.

> **First-time activation:** If Antigravity is already running and `ANTIGRAVITY_CSRF_TOKEN` is not set in your shell, enable **Claude Bridge** in Antigravity's Plugins Manager or refresh `claude-bridge_claude-bridge` in MCP Servers settings.

---

## Usage

### Conversational & Visual Entrypoints

Once **Claude Bridge** is enabled in Antigravity:
- Open **Claude Remote** from Antigravity's side pane (`aux_pane`) or global sidebar (`global`), or ask the agent to open it.
- Try the suggested prompts from [`plugin/plugin.json`](./plugin/plugin.json):
  - *"List my active Claude Code sessions and their current status"*
  - *"Open the Claude Remote Control Console for this workspace"*
  - *"Ask my Claude session in this project to summarize its recent progress"*

### MCP Tools

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `claude_open_console` | `model`, `app` | Open or update the interactive **Claude Remote Control Console** (`aux_pane` / `global`) with optional `sessionId` and `cwd`. |
| `claude_list_sessions` | `model`, `app` | Discover active, waiting, idle, and recent Claude Code sessions across local workspaces (`cwd`, `includeCompleted`). |
| `claude_list_models` | `model`, `app` | Fetch all available Claude model versions from the local Claude Code CLI (`forceRefresh`). |
| `claude_get_transcript` | `model`, `app` | Tail-read normalized turns and tool calls from a session's `.jsonl` transcript (`limit`, `beforeLine`). |
| `claude_send_prompt` | `model`, `app` | Start a new headless Claude session or send a prompt to an existing one (`sessionId`, `cwd`, `forkSession`, `permissionMode`, `model`, `waitForCompletion`). |
| `claude_poll_events` | `app` only | Poll buffered NDJSON streaming events for a managed session (`sessionId`, `cursor`) without consuming Antigravity LLM tokens. |
| `claude_stop_session` | `model`, `app` | Gracefully interrupt a running session (`SIGINT` → `SIGTERM`) while keeping its `.jsonl` transcript intact. |

### Optional: Claude Code Hook Notifications

To notify Antigravity when a standalone or background Claude Code session stops or waits for input, point Claude Code's `Notification` / `Stop` hooks to the installed script:

```text
~/.gemini/config/plugins/claude-bridge/hooks/notify-antigravity.sh
```

---

## Repository Structure

```text
.
├── src/                  # TypeScript MCP server, session discovery, process manager, transcript reader
├── ui/                   # Vite-bundled MCP App Remote Control Console (HTML/CSS/TS)
├── plugin/               # Installable claude-bridge plugin manifest, MCP config, skill, assets, hooks
├── scripts/              # Plugin installer (install-plugin.mjs) and rebuild script (build-and-reinstall.sh)
├── test/                 # Node test runner suite (npm test)
├── .agents/plugins/      # Workspace-local development plugins (developer, senior-ba)
├── docs/                 # Architecture and technology selection docs
└── specs/                # Engineering specifications and task breakdown
```

## Documentation

- [docs/README.md](./docs/README.md) — Stack summary and documentation index
- [docs/architecture.md](./docs/architecture.md) — System architecture, protocols, and end-to-end flows
- [specs/README.md](./specs/README.md) — Implementation milestones, tool contracts, and UI console specs
