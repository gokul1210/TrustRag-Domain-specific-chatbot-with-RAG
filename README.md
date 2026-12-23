# Domain Specific Chatbot with RAG (TrustRAG)

TrustRAG is a local-first, domain-specific Retrieval-Augmented Generation (RAG) web workspace powered by **Ollama**, **BGE-M3** (`1024`-dim multilingual embeddings), **BAAI/bge-reranker-v2-m3**, **Qwen 2.5 7B**, **ChromaDB**, **FastAPI**, and **React + TypeScript + Tailwind CSS**.

## Model Stack

| Role | Default Model | Source |
|---|---|---|
| **Embeddings (1024-d)** | `bge-m3` | Ollama (`/api/embed`) · `BAAI/bge-m3` |
| **Cross-Encoder Reranker** | `BAAI/bge-reranker-v2-m3` | `sentence-transformers` (ONNX FastEmbed fallback) |
| **Chat Generation** | `qwen2.5:7b` | Ollama (`/api/chat`) · fallback `llama3.2` |

Pull the required Ollama models:

```bash
ollama pull bge-m3
ollama pull qwen2.5:7b
```

*(Legacy `nomic-embed-text` 768-dim and `llama3.2` remain supported via `.env`.)*

## Key Capabilities

- **Single-Sidebar SaaS Workspace**: Collapsible left sidebar with navigation, chronological searchable **Recent Chats** (`Today`, `Yesterday`, `Previous 7 days`), inline rename/delete, and full-width ChatGPT-style workspace with Light/Dark themes and mobile drawer.
- **Versioned ChromaDB Collections & Safe Migration**: Collections are versioned per user, KB, and embedding model (`kb_{uid}_{kb_id}_{model_slug}_v2`). `kb.migrate_kb_embeddings` / `POST /api/kbs/{kb_id}/migrate` re-embeds chunks into a new versioned collection, validates vector counts + smoke queries, and preserves old collections without mixing embedding models.
- **Hybrid Retrieval + BGE Reranking**: Dense semantic search (ChromaDB cosine) + BM25 merged via Reciprocal Rank Fusion (RRF), reranked by `BAAI/bge-reranker-v2-m3`, with configurable **Top-K**, **similarity threshold**, and **reranker toggle**.
- **Document Ingestion & OCR**: `PDF` (with `PyMuPDF` + `RapidOCR`/`Tesseract` fallback), `DOCX`, `TXT`, `MD`, and `CSV`, structure-aware chunking with overlap, background progress tracking, preview, and searchable chunk viewer.
- **Grounded Answers & Verification**: Prompt-injection isolation (`<untrusted_context>`), inline document/page citations `[1]`, `[2]`, clickable citation passage drawer, and sentence-level evidence verification (labelled as model judgement).
- **Multi-User Security & Hosting**: Scrypt password hashing, JWT `httpOnly` cookie sessions (`Bearer` fallback), server-side token revocation, login rate limiting (`429`), strict per-user isolation, `GET /health` probe, `TRUSTRAG_DATA_DIR` persistence, `OLLAMA_API_KEY` remote proxy auth, `Dockerfile`, `render.yaml`, and `Procfile`.

## Quick Start

### Windows (PowerShell)

```powershell
cd trustrag
ollama pull bge-m3
ollama pull qwen2.5:7b
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
Set-Location frontend; npm ci; npm run build; Set-Location ..
.\.venv\Scripts\python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

### macOS / Linux

```bash
cd trustrag
ollama pull bge-m3
ollama pull qwen2.5:7b
sh start.sh
```

Open `http://localhost:8000` (Swagger API docs at `/docs`, health probe at `/health`).

## Testing

```bash
pytest -v test_core.py test_app.py test_kb.py test_evaluation.py test_api.py
pytest -v test_e2e_playwright.py
```

## Documentation

- [Setup Guide](docs/SETUP.md)
- [Architecture & Data Flow](docs/ARCHITECTURE.md)
- [REST & SSE API Reference](docs/API.md)
- [Testing Guide](docs/TESTING.md)
- [Deployment Guide](docs/DEPLOYMENT.md)
- Environment template: [.env.example](.env.example)
