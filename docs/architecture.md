# Architecture: Remote-Controlling Claude Sessions from Antigravity

## 1. Problem & Goal

You want to use **Antigravity** as a **remote control plane** for **Claude Code** sessions running on your machine:
- Discover active, idle, waiting, and recent Claude Code sessions across workspaces.
- Inspect live progress and conversation transcripts without switching terminals/IDEs.
- Send prompts, follow-up instructions, or stop/resume signals to a specific Claude session.
- Do this either **conversationally** (asking the Antigravity agent to drive Claude) or **visually** (via a dedicated Remote Control Console inside Antigravity's side pane / sidebar).

---

## 2. Technology, Tool, and Protocol Selection

### 2.1 Why Not Screen-Scraping or Cloud Relay?

| Approach | Pros | Cons | Verdict |
| :--- | :--- | :--- | :--- |
| **Claude `remote-control` (Anthropic Cloud)** | Official web/mobile UI (`claude.ai/code`) | Routes through Anthropic's cloud relay; designed for browser/mobile, not programmable by Antigravity. | **Rejected** |
| **Terminal `tmux` / PTY scraping** | Can attach to an existing interactive TUI | Brittle ANSI escape parsing, race conditions on input, no structured tool/event stream. | **Fallback only** (for attaching to raw TTYs) |
| **Claude Code Undocumented Unix Sockets (`/run/user/.../cc-socks/*.sock`)** | Low-level IPC used by Claude IDE/peer features | Undocumented internal protocol; subject to breaking changes across Claude updates. | **Rejected** |
| **MCP Server + MCP App + Claude `stream-json` & `claude agents --json`** | **Documented, structured, bidirectional, local-first, zero-latency UI in Antigravity** | Resuming an already-open interactive TUI session requires `--resume <sessionId>` in headless/bg mode (or stopping the conflicting lock if needed). | **Chosen** |

### 2.2 Selected Technologies & Protocols

1. **Integration Protocol: Model Context Protocol (MCP) over `stdio`**
   - Antigravity natively hosts MCP servers declared in `mcp_config.json` inside a plugin.
   - Using `stdio` (JSON-RPC 2.0) keeps everything local, requires no open TCP ports or TLS certificates, and ties the bridge lifecycle directly to the Antigravity plugin.

2. **UI Protocol: MCP Apps (`ext-apps`, SEP-1865) over `postMessage` JSON-RPC**
   - Antigravity implements SEP-1865 (`ui://` HTML resource with MIME type `text/html;profile=mcp-app`).
   - Tools marked with `com.google.antigravity/ui.entrypoints` (`aux_pane` and `global`) open a persistent **Claude Remote Control Console** in Antigravity's side pane or left sidebar.
   - Tools marked `visibility: ["app"]` let the UI poll session status, tail transcripts, and send prompts directly through the MCP server **without consuming Antigravity LLM tokens** on every UI refresh.

3. **Claude Control Protocol: Headless Bidirectional NDJSON (`stream-json`)**
   - `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --resume <sessionId>`
   - Provides structured newline-delimited JSON (NDJSON) events in real time: assistant text deltas, tool calls, tool results, hook events, cost/usage, and `session_id`.
   - For fire-and-forget background runs, `claude --bg --resume <sessionId>` + `claude logs <id>` + `claude stop <id>` can also be used.

4. **Claude Discovery & History: `claude agents --json` + JSONL Transcripts**
   - `claude agents --json` (and `--all`) returns a structured JSON array of sessions (`pid`, `cwd`, `kind`, `startedAt`, `sessionId`, `name`, `status`, `waitingFor`).
   - Full conversation history lives on disk at `~/.claude/projects/<project-slug>/<sessionId>.jsonl`, enabling instant transcript rendering without spawning a `claude` process.

5. **Packaging & Distribution: Antigravity Plugin**
   - Bundled as a single Antigravity plugin (`plugin.json`, `mcp_config.json`, `skills/claude-remote/SKILL.md`).
   - Can be installed globally (`~/.gemini/config/plugins/claude-bridge/`) or per-workspace (`.agents/plugins/claude-bridge/`).

6. **Optional Reverse Notification: Antigravity `ConversationService` (Connect HTTP+JSON)**
   - Claude Code hooks (`Notification`, `Stop`) can call `http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/CreateConversation` (with `x-antigravity-csrf-token`) to alert Antigravity when a long-running Claude task finishes or blocks on input.

---

## 3. High-Level System Architecture

```mermaid
flowchart LR
    subgraph AGY["Antigravity Host"]
        Agent["Antigravity Agent"]
        UI["MCP App UI<br/>(Side Pane / Sidebar)"]
        ConvAPI["ConversationService<br/>(Connect HTTP+JSON)"]
    end

    subgraph Bridge["claude-bridge Plugin (Node.js / TypeScript)"]
        MCP["MCP Server (stdio JSON-RPC)"]
        ProcMgr["Claude Process Manager"]
        Watcher["Session & Transcript Reader"]
    end

    subgraph Claude["Local Claude Code Runtime"]
        CLI["claude agents --json"]
        Worker["claude -p --input-format stream-json<br/>--output-format stream-json --resume"]
        Files["~/.claude/sessions/*.json<br/>~/.claude/projects/*/*.jsonl"]
    end

    Agent <-->|"MCP Tools (model)"| MCP
    UI <-->|"MCP Apps postMessage<br/>+ app-only tools"| MCP
    MCP --> ProcMgr
    MCP --> Watcher
    Watcher -->|"polls / reads"| CLI
    Watcher -->|"tails"| Files
    ProcMgr <-->|"NDJSON stdin/stdout"| Worker
    Worker -->|"writes"| Files
    Worker -.->|"optional hook callback"| ConvAPI
```

---

## 4. How It Works (End-to-End Flows)

### 4.1 Flow A: Discovering & Inspecting Sessions
1. User opens the **Claude Remote Control** pane in Antigravity (via sidebar/side-pane `+` menu) or asks the Antigravity agent: *"List my active Claude sessions"*.
2. The MCP Server runs `claude agents --json --all` (or reads `~/.claude/sessions/*.json` as fast fallback) and maps each session's `cwd` to its project transcript directory `~/.claude/projects/<slug>/<sessionId>.jsonl`.
3. The UI (or agent) displays sessions grouped by workspace (`cwd`), showing `name`, `sessionId`, `status` (`idle`, `running`, `waiting`), and `waitingFor` reason.
4. Clicking a session in the UI calls the `app`-only tool `claude_get_transcript(sessionId, tailLines)` which parses the JSONL file into clean user/assistant/tool messages.

### 4.2 Flow B: Remote-Controlling a Session (Send Prompt / Resume)
1. User types a prompt in the Remote Control Console (or asks the Antigravity agent to delegate a task to a Claude session).
2. `ProcMgr` checks if a managed `stream-json` child process is already running for `sessionId`:
   - **If yes**: writes an NDJSON user message to the child process's `stdin`.
   - **If no**: spawns `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --resume <sessionId>` in the session's `cwd` (or starts a new session if no `sessionId` is provided).
3. As Claude streams NDJSON events on `stdout`, `ProcMgr` buffers them into an in-memory ring buffer per session:
   - The MCP App UI polls `claude_poll_events(sessionId, cursor)` every ~500ms while active to render live streaming text and tool calls.
   - If invoked by the Antigravity agent (`claude_send_prompt` with `waitForCompletion: true`), the tool awaits the final `result` event and returns a structured summary + `sessionId` to the Antigravity agent.

### 4.3 Flow C: Permission Handling in Remote Mode
Because headless `claude -p` cannot display an interactive terminal prompt:
- Each managed session is launched with an explicit `--permission-mode` (`default`, `acceptEdits`, `plan`, or `bypassPermissions`) and optional `--allowedTools` / `--disallowedTools`, configurable per session from the Remote Control Console.
- Default recommended mode for remote control from Antigravity is `acceptEdits` (or `plan` for read-only analysis), with an explicit toggle in the UI for `bypassPermissions` when running in trusted/sandboxed repos.

### 4.4 Flow D: Stopping / Interrupting a Session
- Clicking **Stop** in the UI (or calling `claude_stop_session`) sends `SIGINT` to the managed `claude` child process (graceful interrupt), or `claude stop <id>` for `--bg` sessions, preserving the `.jsonl` transcript so the session can be resumed later.

---

## 5. Key Constraints & Design Decisions

1. **Interactive Terminal vs. Headless `stream-json`**:
   - If a Claude session is currently open in a VS Code/terminal TUI, running `--resume <sessionId>` from Antigravity continues from the same persisted `.jsonl` history, or `--fork-session` can be used to branch without colliding with the open TUI. The UI should surface a **"Fork vs. Resume"** toggle when `kind === "interactive"` and `status !== "stopped"`.
2. **Context Window Efficiency**:
   - Transcripts can be megabytes long. `claude_get_transcript` must paginate from the tail (`limit`, `beforeLine`) and truncate large tool outputs so neither the MCP App (1 MiB trajectory cap) nor the Antigravity LLM context is flooded.
3. **Security & Isolation**:
   - The MCP server runs locally under the user's OS permissions.
   - `cwd` validation ensures sessions can only be spawned in existing directories.
   - Sensitive environment variables or API keys are never returned in tool `content` or `structuredContent`.
