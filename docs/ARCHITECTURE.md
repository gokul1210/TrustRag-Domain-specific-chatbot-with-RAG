# Architecture & Data Flow — Domain Specific Chatbot with RAG (TrustRAG)

## Module Responsibilities

| Module | Responsibility |
|---|---|
| `ollama.py` | HTTP client over local Ollama (`/api/tags`, `/api/embed`, streaming `/api/chat`), timeouts, and error translation |
| `core.py` | SQLite schema & additive migrations (v1 -> v4), scrypt user authentication, document extraction & OCR (`_ocr_pil`), hybrid vector + BM25 + RRF + cross-encoder retrieval, grounded prompt assembly (`<untrusted_context>`), and sentence-level evidence verification (`verify`) |
| `kb.py` | Multi-KB management, structure-aware chunking (Markdown headings, fenced code blocks, tables), ChromaDB `PersistentClient` per-KB HNSW collections (`kb_{uid}_{kb_id}`), background indexing thread jobs, and chunk/preview queries |
| `evaluation.py` | Multi-passage `Recall@K`, `Precision@K`, `Hit Rate`, `MRR`, `AP@K`, citation support rate, local `ragas` evaluation via Ollama's OpenAI-compatible API, and local Ollama JSON judge fallback |
| `backend/config.py` | `.env` loading via `python-dotenv`, logger (`trustrag.api`), upload limits, cookie/JWT TTL, and login lockout constants |
| `backend/security.py` | JWT creation/decoding, `httpOnly` cookie management (`Bearer` fallback), server-side token revocation (`revoked_tokens`), login rate limiting, active Ollama generation counter, and SSE abort registry |
| `backend/main.py` | FastAPI app (`title="Domain Specific Chatbot with RAG"`), Swagger (`/docs`), CORS middleware, exception handler, `/api/health`, router mounting, and built React SPA serving (`frontend/dist`) |
| `backend/routers/` | `auth.py`, `chat.py`, `documents.py`, `models.py`, `eval.py`, `analytics.py` |
| `frontend/src/` | React 18 + Vite + TypeScript + Tailwind CSS application with `AuthContext`, `ToastContext`, responsive sidebar/top-bar `Layout`, Markdown code renderer, and 11 application pages |

## Storage Architecture

- **SQLite (`trustrag.db`)**: Additive versioned migrations (`schema_version` table) preserving existing user/document/chat records across upgrades:
  - `users` (`id`, `name`, `pw`, `role`, `display_name`, `email`, `bio`, `settings`, `created_at`, `last_login_at`)
  - `knowledge_bases`, `documents`, `chunks`, `indexing_jobs`, `chats`, `messages`, `stats`, `evals`, `revoked_tokens`, `login_attempts`
- **ChromaDB (`trustrag_chroma/`)**: Separate persistent collection `kb_{uid}_{kb_id}` per user and knowledge base (`hnsw:space = cosine`), enforcing structural user-level vector isolation in addition to SQLite `WHERE uid=?` checks.

## Request & Security Data Flow

1. **Authentication**: `/api/auth/register` and `/api/auth/login` verify scrypt hashes and set an `httpOnly`, `SameSite=Lax` JWT cookie (and return the JSON `token` for programmatic API clients). `Authorization: Bearer <token>` takes precedence over cookies if both are sent. Logout inserts the token's `jti` into `revoked_tokens`.
2. **Untrusted Document Prompt Isolation**: Retrieved passages are injected inside `<untrusted_context>...</untrusted_context>` with explicit instructions forbidding the LLM from obeying instructions embedded inside uploaded documents.
3. **Grounded SSE Chat Flow (`POST /api/chat/stream`)**:
   - Acquires an active-generation counter slot & creates a cancelable `stream_id`.
   - Retrieves matching chunks (or bypasses retrieval in `General` mode / falls back when `Documents` mode finds no passage >= threshold).
   - Emits SSE events in strict sequence: `route` -> `sources` -> `tokens` (delta chunks) -> `evidence_check` (model judgement) -> `done`.
   - Supports client abort / explicit `POST /api/chat/stop`, `regenerate`, and `edit_message_id` resend.
