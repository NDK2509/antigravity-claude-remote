import * as fs from "node:fs";
import type { TranscriptResponse, TranscriptToolCall, TranscriptTurn } from "../types.js";
import {
  MAX_TOOL_OUTPUT_CHARS,
  MAX_TRANSCRIPT_PAYLOAD_BYTES,
  summarizeUnknown,
  truncateString,
} from "../utils/strings.js";

export type TranscriptPathResolver = (sessionId: string, cwdHint?: string) => string | undefined;

interface ContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface RawJsonlEntry {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  message?: {
    role?: string;
    content?: string | ContentBlock[];
  };
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (item && typeof item === "object") {
        const block = item as ContentBlock;
        if (block.type === "text" && typeof block.text === "string") {
          parts.push(block.text);
        } else if (block.type === "image") {
          parts.push("[image]");
        } else {
          parts.push(summarizeUnknown(item).text);
        }
      } else {
        parts.push(String(item));
      }
    }
    return parts.join("\n");
  }
  return summarizeUnknown(content).text;
}

/**
 * Reads and normalizes Claude Code `.jsonl` transcript files from the tail.
 */
export class TranscriptReader {
  constructor(private readonly resolvePath: TranscriptPathResolver) {}

  readTranscript(options: {
    sessionId: string;
    cwd?: string;
    limit?: number;
    beforeLine?: number;
  }): TranscriptResponse {
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    const transcriptPath = this.resolvePath(options.sessionId, options.cwd);

    if (!transcriptPath || !fs.existsSync(transcriptPath)) {
      return {
        sessionId: options.sessionId,
        transcriptPath,
        turns: [],
        hasMore: false,
        totalLines: 0,
        payloadTruncated: false,
      };
    }

    let rawContent = "";
    try {
      rawContent = fs.readFileSync(transcriptPath, "utf8");
    } catch {
      return {
        sessionId: options.sessionId,
        transcriptPath,
        turns: [],
        hasMore: false,
        totalLines: 0,
        payloadTruncated: false,
      };
    }

    if (!rawContent.trim()) {
      return {
        sessionId: options.sessionId,
        transcriptPath,
        turns: [],
        hasMore: false,
        totalLines: 0,
        payloadTruncated: false,
      };
    }

    const lines = rawContent.split("\n");
    const totalLines = lines.length;
    const upperBoundLine =
      options.beforeLine !== undefined && options.beforeLine > 0
        ? Math.min(totalLines, options.beforeLine - 1)
        : totalLines;

    const allParsedTurns: TranscriptTurn[] = [];
    for (let i = 0; i < upperBoundLine; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      const turn = this.parseJsonlLine(line, i + 1);
      if (turn) {
        allParsedTurns.push(turn);
      }
    }

    // Merge tool_result-only user turns into preceding assistant tool_use cards when possible
    const mergedTurns = this.mergeToolResults(allParsedTurns);

    const startIdx = Math.max(0, mergedTurns.length - limit);
    let sliced = mergedTurns.slice(startIdx);
    let hasMore = startIdx > 0;
    let payloadTruncated = false;

    // Enforce strict payload size cap (< 512 KB, target <= 400 KB)
    while (sliced.length > 1) {
      const byteLength = Buffer.byteLength(JSON.stringify(sliced), "utf8");
      if (byteLength <= MAX_TRANSCRIPT_PAYLOAD_BYTES) {
        break;
      }
      sliced = sliced.slice(1);
      hasMore = true;
      payloadTruncated = true;
    }

    const nextBeforeLine = hasMore && sliced.length > 0 ? sliced[0].lineNumber : undefined;

    return {
      sessionId: options.sessionId,
      transcriptPath,
      turns: sliced,
      hasMore,
      nextBeforeLine,
      totalLines,
      payloadTruncated,
    };
  }

  private parseJsonlLine(line: string, lineNumber: number): TranscriptTurn | null {
    let entry: RawJsonlEntry;
    try {
      entry = JSON.parse(line) as RawJsonlEntry;
    } catch {
      return null;
    }

    if (entry.type !== "user" && entry.type !== "assistant") {
      return null;
    }
    if (entry.isSidechain) {
      return null;
    }

    const role = entry.type;
    const msgContent = entry.message?.content;
    const textParts: string[] = [];
    const toolCalls: TranscriptToolCall[] = [];
    let isTruncated = false;

    if (typeof msgContent === "string") {
      const t = truncateString(msgContent, 16384);
      textParts.push(t.text);
      if (t.isTruncated) isTruncated = true;
    } else if (Array.isArray(msgContent)) {
      for (const block of msgContent) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string") {
          const t = truncateString(block.text, 16384);
          textParts.push(t.text);
          if (t.isTruncated) isTruncated = true;
        } else if (block.type === "image") {
          textParts.push("[image]");
        } else if (block.type === "tool_use") {
          const summary = summarizeUnknown(block.input, MAX_TOOL_OUTPUT_CHARS);
          if (summary.isTruncated) isTruncated = true;
          toolCalls.push({
            id: block.id,
            name: block.name ?? "unknown_tool",
            inputSummary: summary.text,
            isTruncated: summary.isTruncated,
          });
        } else if (block.type === "tool_result") {
          const rawOut = extractToolResultText(block.content);
          const out = truncateString(rawOut, MAX_TOOL_OUTPUT_CHARS);
          if (out.isTruncated) isTruncated = true;
          toolCalls.push({
            id: block.tool_use_id,
            name: "ToolResult",
            output: out.text,
            isError: Boolean(block.is_error),
            isTruncated: out.isTruncated,
          });
        }
        // Ignore internal "thinking" blocks to keep transcript clean & compact
      }
    }

    const text = textParts.join("\n").trim();
    if (!text && toolCalls.length === 0) {
      return null;
    }

    return {
      id: entry.uuid ?? `line-${lineNumber}`,
      lineNumber,
      role,
      timestamp: entry.timestamp,
      text,
      toolCalls,
      isTruncated,
    };
  }

  private mergeToolResults(turns: TranscriptTurn[]): TranscriptTurn[] {
    const toolIndex = new Map<string, TranscriptToolCall>();
    const result: TranscriptTurn[] = [];

    for (const turn of turns) {
      if (turn.role === "assistant") {
        const cloned: TranscriptTurn = {
          ...turn,
          toolCalls: turn.toolCalls.map((tc) => {
            const copy = { ...tc };
            if (copy.id) {
              toolIndex.set(copy.id, copy);
            }
            return copy;
          }),
        };
        result.push(cloned);
        continue;
      }

      // User turn: attach matching tool_result blocks to prior assistant tool_use cards
      const unmergedToolCalls: TranscriptToolCall[] = [];
      for (const tc of turn.toolCalls) {
        if (tc.name === "ToolResult" && tc.id && toolIndex.has(tc.id)) {
          const target = toolIndex.get(tc.id)!;
          target.output = tc.output;
          target.isError = tc.isError;
          if (tc.isTruncated) {
            target.isTruncated = true;
          }
        } else {
          unmergedToolCalls.push(tc);
        }
      }

      if (turn.text || unmergedToolCalls.length > 0) {
        result.push({
          ...turn,
          toolCalls: unmergedToolCalls,
        });
      }
    }

    return result;
  }
}
