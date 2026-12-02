#!/usr/bin/env bash
# Optional Claude Code Notification / Stop hook script (TASK-015).
# Reads Claude hook JSON from stdin and notifies Antigravity's local
# ConversationService if ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN
# are present in the environment. Always exits 0 so standalone Claude runs
# are never blocked.

set -u

PAYLOAD="$(cat || true)"

if [ -z "${ANTIGRAVITY_LS_ADDRESS:-}" ] || [ -z "${ANTIGRAVITY_CSRF_TOKEN:-}" ]; then
  exit 0
fi

SUMMARY="$(printf '%s' "$PAYLOAD" | node -e '
let data = "";
process.stdin.on("data", c => data += c);
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(data || "{}");
    const hook = j.hook_event_name || "Notification";
    const sid = j.session_id || "unknown";
    const msg = j.message || j.reason || j.cwd || "";
    console.log(`[Claude ${hook}] session=${sid}${msg ? " — " + String(msg).slice(0, 200) : ""}`);
  } catch {
    console.log("[Claude Notification]");
  }
});
' 2>/dev/null || echo "[Claude Notification]")"

BODY="$(node -e '
const summary = process.argv[1];
console.log(JSON.stringify({
  title: summary,
  source: "claude-bridge-hook"
}));
' "$SUMMARY" 2>/dev/null || echo '{}')"

curl -sf -X POST \
  "http://${ANTIGRAVITY_LS_ADDRESS}/product.v1.ConversationService/CreateConversation" \
  -H "Content-Type: application/json" \
  -H "x-antigravity-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
  -d "$BODY" >/dev/null 2>&1 || true

exit 0
