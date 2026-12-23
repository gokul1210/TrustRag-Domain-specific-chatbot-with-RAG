# Testing Guide — Domain Specific Chatbot with RAG (TrustRAG)

## Automated Suites

Run unit, backend integration, isolation, and end-to-end tests from `trustrag/`:

```bash
# Core, legacy UI compatibility, KB/ChromaDB, evaluation, and FastAPI suites
pytest -v test_core.py test_app.py test_kb.py test_evaluation.py test_api.py

# Real-model browser end-to-end test (starts uvicorn + real local Ollama + Playwright)
pytest -v test_e2e_playwright.py
```

## Coverage Summary

| Test File | Scope |
|---|---|
| `test_core.py` | Database migrations, auth hashing, TXT/CSV/PDF extraction, RapidOCR on synthetic image PDFs, chunking, vector/BM25 retrieval, `verify()` evidence checks |
| `test_app.py` | Streamlit legacy smoke tests |
| `test_kb.py` | Multi-KB creation, ChromaDB indexing, background job tracking, structure-aware chunking |
| `test_evaluation.py` | Multi-passage `Recall@K`, `MRR`, citation support metrics, RAGAS/local judge fallback |
| `test_api.py` | Auth registration/login/`httpOnly` cookies/logout revocation/429 rate limiting, upload size & extension validation, background job polling, strict user A vs user B isolation (KBs, docs, previews, chunks, chats, search, evals, analytics), SSE event sequence (`route -> sources -> tokens -> evidence_check -> done`), stop/regenerate/edit-resend, active model switch, and `503` when Ollama is disconnected |
| `test_e2e_playwright.py` | Real browser flow against local `llama3.2` and `nomic-embed-text`: registration, Ollama badge verification, dark/light toggle, mobile drawer menu, `Paper_of_Trustrag.pdf` upload + indexing, grounded chat question, citation side-panel inspection, and model-judged evidence check |

## Frontend Typecheck & Production Build

```bash
cd frontend
npm run typecheck   # tsc --noEmit
npm run build       # tsc --noEmit && vite build
```
