# Setup Guide — Domain Specific Chatbot with RAG (TrustRAG)

## 1. Prerequisites

| Dependency | Minimum Version | Purpose |
|---|---|---|
| Python | 3.10+ | FastAPI backend, RAG pipeline (`core.py`, `kb.py`, `evaluation.py`), tests |
| Ollama | Latest | Local LLM inference and dense embeddings (`ollama.com`) |
| Node.js + npm | 18+ | Building or developing the React + TypeScript + Tailwind frontend |
| Tesseract OCR *(optional)* | 5.x | Primary OCR engine (`RapidOCR` ONNX works automatically if absent) |

## 2. Ollama Install & Model Pull

Install Ollama from <https://ollama.com/download>, start the Ollama daemon (`ollama serve`), and pull models matching your RAM:

```bash
# Required dense embedding model
ollama pull nomic-embed-text

# Pick a chat model matching available memory:
ollama pull llama3.2       # ~2.0 GB — fits 8 GB RAM hosts
ollama pull qwen2.5:7b     # ~4.7 GB — fits 16 GB+ RAM hosts
ollama pull llama3.1:8b    # ~4.9 GB — fits 16 GB+ RAM hosts
```

Verify both models are registered:

```bash
ollama list
```

## 3. Environment Variables

Copy `.env.example` to `.env`:

- **Windows PowerShell**: `Copy-Item .env.example .env`
- **macOS / Linux**: `cp .env.example .env`

Key variables:
- `OLLAMA_URL`: Local Ollama HTTP endpoint (default `http://localhost:11434`).
- `LLM_MODEL` / `EMBED_MODEL`: Default chat & embedding models (`llama3.2`, `nomic-embed-text`).
- `TRUSTRAG_JWT_SECRET`: Secret signing key for session JWTs (generate with `python -c "import secrets; print(secrets.token_urlsafe(48))"`).
- `TRUSTRAG_COOKIE_NAME` / `TRUSTRAG_COOKIE_SECURE`: `httpOnly` session cookie configuration (`false` for HTTP localhost, `true` behind HTTPS).
- `TRUSTRAG_MAX_UPLOAD_MB`: Upload size cap per file (default `25`).
- `TRUSTRAG_LOGIN_MAX_ATTEMPTS`, `TRUSTRAG_LOGIN_WINDOW_SEC`, `TRUSTRAG_LOGIN_LOCKOUT_SEC`: Per-account login brute-force throttling.

## 4. Installing Dependencies & Running

### One-Command Launch

- **Windows**: `start.bat`
- **macOS / Linux**: `sh start.sh`

### Step-by-Step Setup

1. Create a virtual environment and install Python packages:
   ```bash
   python -m venv .venv
   # Windows: .\.venv\Scripts\python -m pip install -r requirements.txt
   # macOS/Linux: .venv/bin/pip install -r requirements.txt
   ```
2. Install frontend packages and build the production React bundle into `frontend/dist/`:
   ```bash
   cd frontend
   npm install
   npm run build
   cd ..
   ```
3. Start FastAPI with Swagger at `http://127.0.0.1:8000/docs`:
   ```bash
   uvicorn backend.main:app --host 127.0.0.1 --port 8000
   ```
4. *(Optional Playwright E2E browser binary setup if Microsoft Edge/Chrome is not on your OS)*:
   ```bash
   pip install playwright
   playwright install chromium
   ```
