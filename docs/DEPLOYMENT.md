# Deployment Guide — Domain Specific Chatbot with RAG (TrustRAG)

## Supported Hosting Options

TrustRAG packages both the FastAPI REST/SSE API (`backend.main:app`) and the compiled React SPA (`frontend/dist/`) into one web service. Deployment descriptors included in the repository:

| Platform / Method | Configuration File | Persistent Storage | Health Probe |
|---|---|---|---|
| **Docker / Fly.io / Cloud Run** | [Dockerfile](../Dockerfile) | Mount volume at `/var/data` (`TRUSTRAG_DATA_DIR=/var/data`) | `GET /health` |
| **Render Web Service** | [render.yaml](../render.yaml) | Managed Disk mounted at `/var/data` (`TRUSTRAG_DATA_DIR=/var/data`) | `GET /health` |
| **Railway / Heroku / Nixpacks** | [Procfile](../Procfile) & [start.sh](../start.sh) | Persistent volume + `TRUSTRAG_DATA_DIR` | `GET /health` |
| **Split Frontend + Backend** | `VITE_API_URL` build var + `TRUSTRAG_CORS_ORIGINS` | Backend volume at `TRUSTRAG_DATA_DIR` | `GET /health` |

## Required Production Commands

- **Frontend Build**:
  ```bash
  cd frontend && npm ci && npm run build
  ```
- **Backend Start** *(binds `0.0.0.0`, honors platform `$PORT`, trusts proxy TLS headers)*:
  ```bash
  uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips=*
  ```
  Or using the universal entrypoint:
  ```bash
  sh start.sh
  ```

## Database & ChromaDB Persistence

- Set `TRUSTRAG_DATA_DIR=/var/data` (or point `TRUSTRAG_DB` and `TRUSTRAG_CHROMA_DIR` explicitly inside your mounted persistent volume).
- SQLite opens with `WAL` journal mode, `foreign_keys=ON`, and `busy_timeout=15000` so concurrent web requests and background indexing threads run safely.
- ChromaDB persists per-user/per-KB HNSW collections (`kb_{uid}_{kb_id}`) inside `<TRUSTRAG_DATA_DIR>/trustrag_chroma`.

## Connecting Remote Ollama in Cloud Hosting

Ollama running on a personal laptop is unreachable from a cloud host unless exposed through a **secured tunnel or reverse proxy** with authentication:

1. Host Ollama on a GPU VM / self-hosted server (or tunnel securely with Cloudflare Tunnel / Tailscale / SSH reverse proxy) behind TLS + Bearer token auth (never leave port `11434` open unauthenticated on the public internet).
2. Ensure both required models are pulled on that Ollama host:
   ```bash
   ollama pull llama3.2
   ollama pull nomic-embed-text
   ```
3. Set in your hosting dashboard:
   - `OLLAMA_URL=https://ollama.your-domain.com`
   - `OLLAMA_API_KEY=<your-proxy-bearer-token>`
   - `LLM_MODEL=llama3.2`
   - `EMBED_MODEL=nomic-embed-text`
   - If using Cloudflare Zero Trust Access: `OLLAMA_CF_ACCESS_CLIENT_ID` and `OLLAMA_CF_ACCESS_CLIENT_SECRET`.

## Required Production Environment Variables

- `TRUSTRAG_ENV=production`
- `TRUSTRAG_JWT_SECRET=<random-48-char-secret>`
- `TRUSTRAG_DATA_DIR=/var/data`
- `TRUSTRAG_COOKIE_SECURE=auto` (automatically enforces `Secure` behind HTTPS/`X-Forwarded-Proto: https`)
- `TRUSTRAG_COOKIE_SAMESITE=lax` (set `none` only if frontend and backend run on different origins over HTTPS)
- `TRUSTRAG_CORS_ORIGINS=https://your-app-domain.com`
- `OLLAMA_URL=https://ollama.your-domain.com`
- `OLLAMA_API_KEY=<token>`

If deploying a **split frontend** (e.g. Vercel/Netlify) separately from FastAPI, set `VITE_API_URL=https://your-backend-domain.com` during `npm run build`, set `TRUSTRAG_CORS_ORIGINS=https://your-frontend-domain.com`, and set `TRUSTRAG_COOKIE_SAMESITE=none`.

## Reverse Proxy SSE Rule

If fronting Uvicorn with Nginx/Caddy, disable response buffering for SSE streaming (`/api/chat/stream`):
```nginx
location /api/chat/stream {
    proxy_pass http://127.0.0.1:8000;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 300s;
}
```
