#!/bin/sh
set -e
cd "$(dirname "$0")"

export PORT="${PORT:-8000}"
export OLLAMA_URL="${OLLAMA_URL:-http://localhost:11434}"
export LLM_MODEL="${LLM_MODEL:-llama3.2}"
export EMBED_MODEL="${EMBED_MODEL:-nomic-embed-text}"

# Only pull Ollama models locally when ollama CLI is installed AND OLLAMA_URL targets localhost
case "$OLLAMA_URL" in
  http://localhost*|http://127.0.0.1*|https://localhost*|https://127.0.0.1*)
    if command -v ollama >/dev/null 2>&1; then
      ollama pull "$LLM_MODEL" || true
      ollama pull "$EMBED_MODEL" || true
    fi
    ;;
esac

# Prefer existing Python environment (Docker/PaaS containers), otherwise bootstrap .venv
if python3 -c "import uvicorn, fastapi" >/dev/null 2>&1; then
  PY_BIN="python3"
elif python -c "import uvicorn, fastapi" >/dev/null 2>&1; then
  PY_BIN="python"
else
  [ -d .venv ] || python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt
  PY_BIN=".venv/bin/python"
fi

if [ ! -f frontend/dist/index.html ] && command -v npm >/dev/null 2>&1; then
  (cd frontend && npm ci && npm run build)
fi

echo "Starting TrustRAG at http://0.0.0.0:${PORT} (Health: /health, Swagger: /docs)"
exec "$PY_BIN" -m uvicorn backend.main:app --host 0.0.0.0 --port "$PORT" --proxy-headers --forwarded-allow-ips=*
