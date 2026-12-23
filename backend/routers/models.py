"""Models router: installed models, active model get/set, test generation, connection health."""
import time
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
import core, ollama
from backend import config, security
from backend.routers.chat import resolve_chat_model

router = APIRouter(tags=["Models"])

class ActiveModelRequest(BaseModel):
    model: str = Field(..., min_length=1, max_length=100)

class ModelTestRequest(BaseModel):
    model: str | None = Field(default=None, max_length=100)
    prompt: str = Field(default="Say hello and confirm you are ready in one concise sentence.", min_length=1, max_length=500)

@router.get("/api/models")
def list_models(user: dict = Depends(security.get_current_user)):
    installed = ollama.models()
    chat_models = [m for m in (installed or []) if "embed" not in m.lower()]
    embed_models = [m for m in (installed or []) if "embed" in m.lower()]
    active = resolve_chat_model(user, None)
    return {
        "ollama_connected": installed is not None,
        "status": "generating" if security.active_generations() > 0 else ("connected" if installed is not None else "disconnected"),
        "ollama_mode": "local" if ollama.is_local_url() else "remote",
        "ollama_error": None if installed is not None else ollama.last_error(),
        "installed": installed or [],
        "chat_models": chat_models,
        "embed_models": embed_models,
        "active_model": active,
        "default_chat_model": core.MODEL,
        "default_embed_model": core.EMBED_MODEL,
        "embed_dim": core.expected_embed_dim(core.EMBED_MODEL),
        "rerank_model": core.RERANK_MODEL,
        "reranker_available": core._reranker() is not None,
    }

@router.get("/api/models/health")
def models_health(user: dict = Depends(security.get_current_user)):
    installed = ollama.models()
    gen = security.active_generations()
    state = "generating" if gen > 0 else ("connected" if installed is not None else "disconnected")
    return {
        "status": state,
        "ollama_connected": installed is not None,
        "ollama_mode": "local" if ollama.is_local_url() else "remote",
        "ollama_error": None if installed is not None else ollama.last_error(),
        "active_generations": gen,
        "installed_count": len(installed or []),
        "active_model": resolve_chat_model(user, None),
        "embed_model": core.EMBED_MODEL,
    }

@router.get("/api/models/active")
def get_active_model(user: dict = Depends(security.get_current_user)):
    return {"active_model": resolve_chat_model(user, None), "embed_model": core.EMBED_MODEL}

@router.put("/api/models/active")
def set_active_model(body: ActiveModelRequest, user: dict = Depends(security.get_current_user)):
    name = body.model.strip()
    installed = ollama.models()
    if installed is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Ollama AI service is disconnected ({ollama.last_error() or ollama._safe_target(ollama._base_url())}).",
        )
    if name not in installed and not any(m.split(":")[0] == name for m in installed):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Model '{name}' is not installed in Ollama. Run: ollama pull {name}",
        )
    core.update_settings(user["id"], {"default_model": name})
    return {"active_model": name}

@router.post("/api/models/test")
def test_model(body: ModelTestRequest, user: dict = Depends(security.get_current_user)):
    model = resolve_chat_model(user, body.model)
    installed = ollama.models()
    if installed is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Ollama AI service is disconnected ({ollama.last_error() or ollama._safe_target(ollama._base_url())}).",
        )
    t0 = time.time()
    security.begin_generation()
    try:
        reply = "".join(ollama.chat(model, [{"role": "user", "content": body.prompt}], 0.2))
    except Exception as exc:
        config.logger.error("Model test failed for '%s': %s", model, exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    finally:
        security.end_generation()
    return {"model": model, "reply": reply, "latency_s": round(time.time() - t0, 3)}
