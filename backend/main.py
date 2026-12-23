"""Main FastAPI application assembling all routers, error handlers, health, and React SPA serving."""
from contextlib import asynccontextmanager
import os
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import core, ollama
from backend import config, security
from backend.routers import analytics, auth, chat, documents, eval as eval_router, models


@asynccontextmanager
async def lifespan(_app: FastAPI):
    con = core.db()
    con.close()
    if config.IS_PROD:
        if not os.getenv("TRUSTRAG_JWT_SECRET", "").strip():
            config.logger.warning("TRUSTRAG_JWT_SECRET is unset in production; set a dedicated secret in environment variables.")
        if not os.getenv("TRUSTRAG_DATA_DIR", "").strip() and not os.getenv("TRUSTRAG_DB", "").strip():
            config.logger.warning("Neither TRUSTRAG_DATA_DIR nor TRUSTRAG_DB is set; SQLite/ChromaDB may use ephemeral container storage.")
        if ollama.is_local_url():
            config.logger.warning("OLLAMA_URL points to localhost in production (%s). Set OLLAMA_URL to your hosted/tunneled Ollama endpoint if Ollama runs remotely.", ollama._safe_target(ollama._base_url()))
    yield


app = FastAPI(
    title="Domain Specific Chatbot with RAG",
    description="TrustRAG REST & SSE API built over core.py and ollama.py with ChromaDB and Ollama.",
    version="3.2.0",
    docs_url="/docs" if config.DOCS_ENABLED else None,
    redoc_url="/redoc" if config.DOCS_ENABLED else None,
    openapi_url="/openapi.json" if config.DOCS_ENABLED else None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.CORS_ORIGINS,
    allow_origin_regex=config.CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    config.logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


def _check_database() -> bool:
    try:
        con = core.db()
        try:
            con.execute("SELECT 1").fetchone()
            return True
        finally:
            con.close()
    except Exception as exc:
        config.logger.error("Database health check failed: %s", exc)
        return False


@app.get("/health", tags=["System"])
def platform_health():
    """Minimal platform health check without exposing secrets or sensitive paths."""
    db_ok = _check_database()
    installed = ollama.models()
    gen = security.active_generations()
    ollama_status = "generating" if gen > 0 else ("connected" if installed is not None else "disconnected")
    payload = {
        "status": "ok" if db_ok else "degraded",
        "database": "connected" if db_ok else "error",
        "ollama": ollama_status,
    }
    return JSONResponse(
        status_code=status.HTTP_200_OK if db_ok else status.HTTP_503_SERVICE_UNAVAILABLE,
        content=payload,
    )


@app.get("/api/health", tags=["System"])
def health():
    db_ok = _check_database()
    installed = ollama.models()
    gen = security.active_generations()
    ollama_status = "generating" if gen > 0 else ("connected" if installed is not None else "disconnected")
    return JSONResponse(
        status_code=status.HTTP_200_OK if db_ok else status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "status": "ok" if db_ok else "degraded",
            "title": "Domain Specific Chatbot with RAG",
            "database_connected": db_ok,
            "ollama_connected": installed is not None,
            "ollama_status": ollama_status,
            "ollama_mode": "local" if ollama.is_local_url() else "remote",
            "ollama_auth_configured": bool((os.getenv("OLLAMA_API_KEY") or os.getenv("OLLAMA_BEARER_TOKEN") or "").strip()),
            "ollama_error": None if installed is not None else ollama.last_error(),
            "installed_models": installed or [],
            "max_upload_mb": config.MAX_UPLOAD_BYTES // (1024 * 1024),
        },
    )


app.include_router(auth.router)
app.include_router(chat.router)
app.include_router(documents.router)
app.include_router(models.router)
app.include_router(eval_router.router)
app.include_router(analytics.router)

_DIST_DIR = os.path.join(config.BASE_DIR, "frontend", "dist")
_ASSETS_DIR = os.path.join(_DIST_DIR, "assets")
if os.path.isdir(_ASSETS_DIR):
    app.mount("/assets", StaticFiles(directory=_ASSETS_DIR), name="frontend-assets")


@app.get("/{full_path:path}", include_in_schema=False)
def serve_spa(full_path: str):
    if full_path.startswith("api/") or full_path in ("api", "health", "docs", "redoc", "openapi.json"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found.")
    index_file = os.path.join(_DIST_DIR, "index.html")
    if os.path.isfile(index_file):
        dist_real = os.path.realpath(_DIST_DIR)
        candidate = os.path.realpath(os.path.join(_DIST_DIR, full_path))
        if full_path and candidate.startswith(dist_real + os.sep) and os.path.isfile(candidate):
            return FileResponse(candidate)
        return FileResponse(index_file)
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Frontend not built yet. Run npm run build in frontend/.")
