export const MAX_TOOL_OUTPUT_CHARS = 4096;
export const MAX_TRANSCRIPT_PAYLOAD_BYTES = 400 * 1024; // Well below 512 KB and 1 MiB Antigravity cap

export interface TruncatedString {
  text: string;
  isTruncated: boolean;
}

/**
 * Truncates a string to maxChars, appending a clear notice if truncated.
 */
export function truncateString(
  value: string,
  maxChars: number = MAX_TOOL_OUTPUT_CHARS,
): TruncatedString {
  if (value.length <= maxChars) {
    return { text: value, isTruncated: false };
  }
  const suffix = `\n... [truncated ${value.length - maxChars} chars]`;
  const sliceLen = Math.max(0, maxChars - suffix.length);
  return {
    text: value.slice(0, sliceLen) + suffix,
    isTruncated: true,
  };
}

/**
 * Safely serializes an arbitrary value (e.g. tool input object) to a compact truncated string.
 */
export function summarizeUnknown(
  value: unknown,
  maxChars: number = MAX_TOOL_OUTPUT_CHARS,
): TruncatedString {
  if (typeof value === "string") {
    return truncateString(value, maxChars);
  }
  if (value === undefined || value === null) {
    return { text: "", isTruncated: false };
  }
  try {
    const serialized = JSON.stringify(value);
    return truncateString(serialized, maxChars);
  } catch {
    return truncateString(String(value), maxChars);
  }
}

/**
 * Converts a workspace path into Claude Code's project directory slug.
 * Example: /home/kynguyen/Projects/customer-app -> -home-kynguyen-Projects-customer-app
 */
export function encodeClaudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/**
 * Validates that a session ID contains only safe filename characters.
 */
export function isSafeSessionId(sessionId: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(sessionId);
}
