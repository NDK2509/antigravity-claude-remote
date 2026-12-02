import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { TranscriptReader } from "../src/transcript/TranscriptReader.js";
import { MAX_TOOL_OUTPUT_CHARS, MAX_TRANSCRIPT_PAYLOAD_BYTES } from "../src/utils/strings.js";

test("TranscriptReader returns empty result for missing or empty files", () => {
  const reader = new TranscriptReader(() => undefined);
  const res = reader.readTranscript({ sessionId: "missing" });
  assert.equal(res.turns.length, 0);
  assert.equal(res.hasMore, false);
  assert.equal(res.totalLines, 0);
});

test("TranscriptReader parses turns, filters internal blobs, merges tool_result, truncates >4KB, and paginates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-tr-"));
  try {
    const file = path.join(dir, "sess.jsonl");
    const longOutput = "X".repeat(6000);
    const lines = [
      JSON.stringify({ type: "session-owner", sessionId: "sess" }),
      JSON.stringify({ type: "queue-operation", operation: "enqueue" }),
      JSON.stringify({
        type: "api-request-blob",
        message: { role: "system", content: [{ type: "text", text: "INTERNAL SYSTEM PROMPT" }] },
      }),
      JSON.stringify({
        type: "user",
        uuid: "u1",
        timestamp: "2026-12-02T01:00:00Z",
        message: {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", data: "AAAA" } },
            { type: "text", text: "First question" },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-12-02T01:00:02Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "secret thoughts" },
            { type: "text", text: "Checking file..." },
            { type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "src/app.ts" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        uuid: "u2",
        timestamp: "2026-12-02T01:00:03Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tool-1", content: longOutput }],
        },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a2",
        timestamp: "2026-12-02T01:00:04Z",
        message: { role: "assistant", content: [{ type: "text", text: "All done!" }] },
      }),
    ];
    fs.writeFileSync(file, lines.join("\n") + "\n");

    const reader = new TranscriptReader(() => file);

    // Tail read limit=2
    const page1 = reader.readTranscript({ sessionId: "sess", limit: 2 });
    assert.equal(page1.turns.length, 2);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.turns[0].id, "a1");
    assert.equal(page1.turns[0].toolCalls.length, 1);
    assert.equal(page1.turns[0].toolCalls[0].name, "Read");
    assert.ok((page1.turns[0].toolCalls[0].output?.length ?? 0) <= MAX_TOOL_OUTPUT_CHARS);
    assert.equal(page1.turns[0].toolCalls[0].isTruncated, true);
    assert.equal(page1.turns[1].id, "a2");
    assert.equal(page1.turns[1].text, "All done!");

    // Earlier page using beforeLine
    const page2 = reader.readTranscript({
      sessionId: "sess",
      limit: 5,
      beforeLine: page1.nextBeforeLine,
    });
    assert.equal(page2.turns.length, 1);
    assert.equal(page2.turns[0].id, "u1");
    assert.ok(page2.turns[0].text.includes("[image]"));
    assert.ok(page2.turns[0].text.includes("First question"));
    assert.equal(page2.hasMore, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TranscriptReader enforces total payload size cap well below 512 KB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bridge-cap-"));
  try {
    const file = path.join(dir, "huge.jsonl");
    const bigText = "B".repeat(16000);
    const lines: string[] = [];
    for (let i = 0; i < 40; i++) {
      lines.push(
        JSON.stringify({
          type: i % 2 === 0 ? "user" : "assistant",
          uuid: `turn-${i}`,
          message: { role: i % 2 === 0 ? "user" : "assistant", content: bigText },
        }),
      );
    }
    fs.writeFileSync(file, lines.join("\n") + "\n");

    const reader = new TranscriptReader(() => file);
    const res = reader.readTranscript({ sessionId: "huge", limit: 200 });
    const bytes = Buffer.byteLength(JSON.stringify(res.turns), "utf8");
    assert.ok(bytes <= MAX_TRANSCRIPT_PAYLOAD_BYTES, `Expected <= ${MAX_TRANSCRIPT_PAYLOAD_BYTES}, got ${bytes}`);
    assert.equal(res.payloadTruncated, true);
    assert.equal(res.hasMore, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
