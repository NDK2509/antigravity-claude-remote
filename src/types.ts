export type PermissionMode = "acceptEdits" | "plan" | "default" | "bypassPermissions";

export type SessionStatus = "running" | "waiting" | "idle" | "stopped" | "error";

export type SessionKind = "interactive" | "background" | "managed";

export interface SessionSummary {
  sessionId: string;
  name: string;
  cwd: string;
  status: SessionStatus;
  waitingFor?: string;
  kind: SessionKind;
  model?: string;
  startedAt: number;
  pid?: number;
  transcriptPath?: string;
  transcriptExists: boolean;
  transcriptSizeBytes?: number;
}

export interface TranscriptToolCall {
  id?: string;
  name: string;
  inputSummary?: string;
  output?: string;
  isError?: boolean;
  isTruncated?: boolean;
}

export interface TranscriptTurn {
  id: string;
  lineNumber: number;
  role: "user" | "assistant";
  timestamp?: string;
  text: string;
  toolCalls: TranscriptToolCall[];
  isTruncated: boolean;
}

export interface TranscriptResponse {
  sessionId: string;
  transcriptPath?: string;
  turns: TranscriptTurn[];
  hasMore: boolean;
  nextBeforeLine?: number;
  totalLines: number;
  payloadTruncated: boolean;
}

export interface BufferedEvent {
  cursor: number;
  timestamp: number;
  type: string;
  subtype?: string;
  sessionId?: string;
  textDelta?: string;
  toolUse?: {
    id?: string;
    name: string;
    inputSummary?: string;
  };
  toolResult?: {
    toolUseId?: string;
    output: string;
    isError?: boolean;
    isTruncated?: boolean;
  };
  result?: {
    resultText: string;
    isError: boolean;
    costUsd?: number;
    durationMs?: number;
  };
  rawType?: string;
}

export interface SendPromptResult {
  sessionId: string;
  status: SessionStatus;
  cursor: number;
  model?: string;
  resultText?: string;
  costUsd?: number;
  durationMs?: number;
  forkedFrom?: string;
}

export interface PollEventsResult {
  sessionId: string;
  events: BufferedEvent[];
  nextCursor: number;
  status: SessionStatus;
  waitingFor?: string;
  managed: boolean;
}

export interface StopSessionResult {
  sessionId: string;
  stopped: boolean;
  method: "sigint" | "sigterm" | "claude_stop" | "not_running";
  status: SessionStatus;
  message: string;
}

export interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAdaptiveThinking?: boolean;
  supportsFastMode?: boolean;
  supportsAutoMode?: boolean;
  supportsThinkingOff?: boolean;
}

export interface ListModelsResult {
  models: ClaudeModelInfo[];
  source: "claude_cli" | "fallback";
  fetchedAt: number;
  error?: string;
}
