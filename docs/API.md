# REST & SSE API Reference — Domain Specific Chatbot with RAG (TrustRAG)

Interactive OpenAPI/Swagger documentation is served automatically at `/docs` (ReDoc at `/redoc`, schema at `/openapi.json`).

## Authentication (`backend/routers/auth.py`)

Authentication uses a signed JWT stored in the `trustrag_session` `httpOnly` cookie (or `Authorization: Bearer <token>` header, which takes precedence if provided).

- `POST /api/auth/register` — Create account (`username`, `password`), returns `201` + sets `httpOnly` cookie. First account defaults to `admin`, subsequent accounts to `user`.
- `POST /api/auth/login` — Authenticate account; throttles repeated failures with `429 Too Many Requests`.
- `POST /api/auth/logout` — Revoke token `jti` server-side and clear cookie.
- `GET /api/auth/me` — Return active authenticated user profile & settings.
- `GET / PATCH /api/profile` — Read or update `display_name`, `email`, `bio`.
- `POST /api/profile/password` — Verify current scrypt hash and rotate password.
- `GET / PUT /api/settings` — Read or save persisted user preferences (`theme`, `default_model`, `default_mode`, `default_threshold`, `default_temperature`, `default_kb_id`, `default_eval_method`).
- `GET /api/admin/users`, `PATCH /api/admin/users/{id}/role` — Admin-only role management (`user` / `admin`).

## Knowledge Bases & Documents (`backend/routers/documents.py`)

Every query filters strictly by `uid = current_user["id"]`.

- `GET / POST /api/kbs` — List or create knowledge bases with `chunk_size` (30–2000) and `chunk_overlap` (0–500).
- `PATCH / DELETE /api/kbs/{kb_id}` — Update defaults or delete non-last KB (SQLite + ChromaDB).
- `GET /api/kbs/{kb_id}/documents` — List documents and ingestion statuses.
- `POST /api/kbs/{kb_id}/documents` — Multipart upload (`.pdf`, `.docx`, `.txt`, `.md`, `.csv`, size-checked against `TRUSTRAG_MAX_UPLOAD_MB`); supports `background=true` job creation.
- `GET /api/kbs/{kb_id}/jobs`, `GET /api/jobs/{job_id}` — Poll background indexing stage, chunk counts, and progress (`0.0` to `1.0`).
- `GET / DELETE /api/kbs/{kb_id}/documents/{filename}` — Delete document & vectors across SQLite + ChromaDB.
- `GET /api/kbs/{kb_id}/documents/{filename}/preview` — Inspect extracted page-by-page text.
- `GET /api/kbs/{kb_id}/documents/{filename}/chunks?search=&offset=&limit=` — Paginated/searchable chunk viewer.
- `POST /api/kbs/{kb_id}/reindex` — Re-embed and rebuild ChromaDB collection for a KB.

## Streaming Chat & Conversations (`backend/routers/chat.py`)

- `GET / POST /api/chats` (aliases `/api/chat/conversations`) — List/search (`?q=&kb_id=`) or create conversations.
- `GET / PATCH / DELETE /api/chats/{chat_id}` — Fetch full message thread, rename title / switch KB, or delete.
- `POST /api/chat/stream` — Server-Sent Events endpoint emitting JSON payloads with `event:` types in strict order:
  1. `route`: `{"chat_id", "stream_id", "route": "rag"|"general"|"fallback", "model"}`
  2. `sources`: `{"sources": [{"doc", "page", "text", "score", "kb_id", "chunk_index", "heading"}]}`
  3. `tokens`: repeated `{"delta": "..."}` text chunks
  4. `evidence_check`: `{"checks": [{"claim", "source"}], "judgement_note": "..."}`
  5. `done`: `{"chat_id", "user_message_id", "assistant_message_id", "stopped": bool, "seconds": float}`
- `POST /api/chat/stop` — Signal active `stream_id` to stop token generation cleanly.

## Models & Health (`backend/routers/models.py`, `backend/main.py`)

- `GET /health` — Lightweight container/platform probe returning database connectivity (`SELECT 1`) and Ollama status without exposing secrets or paths (`503` on DB failure).
- `GET /api/health` — Public system health + live `ollama_status` (`connected` | `disconnected` | `generating`), `ollama_mode` (`local` | `remote`), and `database_connected`.
- `GET /api/models` — List installed chat & embedding models, active model, and reranker status.
- `GET /api/models/health` — Authenticated model runtime status and active generation count.
- `GET / PUT /api/models/active` — Read or validate & switch active Ollama chat model (returns `503` if Ollama is disconnected, `404` if model is not pulled).
- `POST /api/models/test` — Run a live prompt against a selected Ollama model and report reply + latency.

## Evaluation & Analytics (`backend/routers/eval.py`, `backend/routers/analytics.py`)

- `POST /api/eval/retrieval` — Benchmark `Vector`, `BM25`, `Hybrid`, and `Hybrid + rerank` (`Recall@K`, `Precision@K`, `Hit Rate`, `MRR`, latency).
- `POST /api/eval/rag` — End-to-end RAG evaluation with `Faithfulness`, `Answer Relevance`, `Context Precision`, `Context Recall`, and `Citation Support Rate`.
- `POST /api/eval/upload` — Multipart CSV upload benchmark.
- `GET /api/eval/runs` — Stored evaluation history for current user.
- `GET /api/eval/export` — Download CSV summary (`evaluation.csv`).
- `GET /api/analytics` — Real per-user counts (`answers_generated`, `documents`, `knowledge_bases`, `chunks`, `chats`, `eval_runs`, `avg_response_seconds`, `by_route`, `by_model`, `per_day`).
