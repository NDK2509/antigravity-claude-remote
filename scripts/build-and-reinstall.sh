#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLUGIN_NAME="claude-bridge"
MCP_SERVER_NAME="claude-bridge_claude-bridge"
SKIP_TEST=false

for arg in "$@"; do
  case "$arg" in
    --skip-test)
      SKIP_TEST=true
      ;;
    -h|--help)
      cat <<EOF
Usage: $(basename "$0") [--skip-test]

Type-checks, builds, tests (unless --skip-test), reinstalls the ${PLUGIN_NAME}
plugin into Antigravity, and refreshes the MCP server if Antigravity env vars
are available.
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

cd "$REPO_ROOT"

echo "==> [1/4] Typechecking..."
npm run typecheck

echo "==> [2/4] Building UI and MCP server..."
npm run build

echo "==> [3/4] Reinstalling plugin into Antigravity..."
node scripts/install-plugin.mjs

if [[ "$SKIP_TEST" == "false" ]]; then
  echo "==> [4/4] Running tests..."
  npm test
else
  echo "==> [4/4] Skipping tests (--skip-test)"
fi

if [[ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
  LS_ADDR="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
  echo "==> Refreshing Antigravity MCP server (${MCP_SERVER_NAME}) at ${LS_ADDR}..."
  if curl -sf -X POST \
    "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
    -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d "{\"serverName\": \"${MCP_SERVER_NAME}\"}" > /dev/null; then
    echo "Refreshed ${MCP_SERVER_NAME} cleanly."
  else
    echo "Warning: Could not refresh ${MCP_SERVER_NAME} via ${LS_ADDR}. Restart it from MCP Servers settings if needed." >&2
  fi
else
  echo "Note: ANTIGRAVITY_CSRF_TOKEN not set; if Antigravity is already running, refresh '${MCP_SERVER_NAME}' in MCP Servers settings."
fi

echo "Done!"
