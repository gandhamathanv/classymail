#!/usr/bin/env bash
# Expose the ClassyMail MCP server as an OpenAPI server via mcpo.
set -euo pipefail
cd "$(dirname "$0")/.."

# Load .env if present (for MCPO_API_KEY / MCPO_PORT).
if [ -f .env ]; then set -a; . ./.env; set +a; fi

if ! command -v uvx >/dev/null 2>&1; then
  echo "error: 'uvx' not found. Install uv: curl -LsSf https://astral.sh/uv/install.sh | sh" >&2
  exit 1
fi
if [ -z "${MCPO_API_KEY:-}" ]; then
  echo "error: MCPO_API_KEY is not set. Generate one: openssl rand -hex 24" >&2
  echo "       then export MCPO_API_KEY=... (or add it to .env)" >&2
  exit 1
fi

exec uvx mcpo --port "${MCPO_PORT:-8000}" --api-key "$MCPO_API_KEY" --config mcpo.config.json
