"""Documents & knowledge base router: upload, background progress, preview, chunks, delete, re-index."""
import os
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field
import core, kb
from backend import config, security

router = APIRouter(tags=["Documents"])

class KBCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    chunk_size: int = Field(default=180, ge=30, le=2000)
    chunk_overlap: int = Field(default=40, ge=0, le=500)

class KBUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    chunk_size: int | None = Field(default=None, ge=30, le=2000)
    chunk_overlap: int | None = Field(default=None, ge=0, le=500)

def _sanitize_filename(name: str | None) -> str:
    clean = os.path.basename((name or "").strip()).replace("\x00", "")
    if not clean or clean in (".", ".."):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid filename.")
    ext = clean.lower().rsplit(".", 1)[-1] if "." in clean else ""
    if ext not in core.SUPPORTED_EXTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '.{ext or 'none'}'. Allowed: {', '.join(sorted(core.SUPPORTED_EXTS))}.",
        )
    return clean

@router.get("/api/kbs")
@router.get("/api/documents/kbs")
def list_kbs(user: dict = Depends(security.get_current_user)):
    return {"items": kb.list_kbs(user["id"])}

@router.post("/api/kbs", status_code=status.HTTP_201_CREATED)
@router.post("/api/documents/kbs", status_code=status.HTTP_201_CREATED)
def create_kb(body: KBCreate, user: dict = Depends(security.get_current_user)):
    try:
        return kb.create_kb(user["id"], body.name, body.description, body.chunk_size, body.chunk_overlap)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        if "UNIQUE" in str(exc).upper():
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Knowledge base name already exists.") from exc
        raise

@router.patch("/api/kbs/{kb_id}")
@router.patch("/api/documents/kbs/{kb_id}")
def update_kb(kb_id: int, body: KBUpdate, user: dict = Depends(security.get_current_user)):
    try:
        return kb.update_kb(
            user["id"], kb_id, name=body.name, description=body.description,
            chunk_size=body.chunk_size, chunk_overlap=body.chunk_overlap,
        )
    except ValueError as exc:
        code = status.HTTP_404_NOT_FOUND if "not found" in str(exc).lower() else status.HTTP_400_BAD_REQUEST
        raise HTTPException(status_code=code, detail=str(exc)) from exc

@router.delete("/api/kbs/{kb_id}")
@router.delete("/api/documents/kbs/{kb_id}")
def delete_kb(kb_id: int, user: dict = Depends(security.get_current_user)):
    if not kb.delete_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return {"ok": True}

@router.get("/api/documents")
def list_user_documents(kb_id: int | None = Query(default=None, ge=1), user: dict = Depends(security.get_current_user)):
    if kb_id is not None and not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return {"items": kb.list_documents(user["id"], kb_id=kb_id)}

@router.get("/api/kbs/{kb_id}/documents")
def list_kb_documents(kb_id: int, user: dict = Depends(security.get_current_user)):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return {"items": kb.list_documents(user["id"], kb_id=kb_id)}

async def _handle_upload(
    uid: int,
    kid: int,
    file: UploadFile,
    background: bool,
    chunk_size: int | None,
    chunk_overlap: int | None,
):
    kb_info = kb.get_kb(uid, kid)
    if not kb_info:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    filename = _sanitize_filename(file.filename)
    if chunk_size is not None and (chunk_size < 30 or chunk_size > 2000):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="chunk_size must be between 30 and 2000.")
    eff_size = chunk_size if chunk_size is not None else kb_info["chunk_size"]
    if chunk_overlap is not None and (chunk_overlap < 0 or chunk_overlap >= eff_size):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="chunk_overlap must satisfy 0 <= overlap < chunk_size.")

    data = await file.read(config.MAX_UPLOAD_BYTES + 1)
    if len(data) > config.MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds {config.MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit.",
        )
    if not data:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty.")

    if background:
        job_id = kb.start_background_indexing(
            uid, filename, data, kb_id=kid, chunk_size=chunk_size, chunk_overlap=chunk_overlap
        )
        return {"status": "queued", "job_id": job_id, "filename": filename, "kb_id": kid}
    try:
        chunks_count = kb.index_document(
            uid, filename, data, kb_id=kid, chunk_size=chunk_size, chunk_overlap=chunk_overlap
        )
    except (ConnectionError, OSError) as exc:
        config.logger.error("Embedding connection failed during upload: %s", exc)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("Document indexing error for '%s': %s", filename, exc)
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return {"status": "ready", "filename": filename, "kb_id": kid, "chunks": chunks_count}

@router.post("/api/kbs/{kb_id}/documents")
async def upload_kb_document(
    kb_id: int,
    file: UploadFile = File(...),
    background: bool = Form(True),
    chunk_size: int | None = Form(None),
    chunk_overlap: int | None = Form(None),
    user: dict = Depends(security.get_current_user),
):
    return await _handle_upload(user["id"], kb_id, file, background, chunk_size, chunk_overlap)

@router.post("/api/documents/upload")
async def upload_document(
    file: UploadFile = File(...),
    kb_id: int | None = Form(None),
    background: bool = Form(True),
    chunk_size: int | None = Form(None),
    chunk_overlap: int | None = Form(None),
    user: dict = Depends(security.get_current_user),
):
    kid = kb_id if kb_id is not None else kb.ensure_default_kb(user["id"])
    return await _handle_upload(user["id"], kid, file, background, chunk_size, chunk_overlap)

@router.get("/api/kbs/{kb_id}/documents/{filename}/preview")
def preview_kb_doc(kb_id: int, filename: str, user: dict = Depends(security.get_current_user)):
    prev = kb.get_document_preview(user["id"], filename, kb_id=kb_id)
    if not prev:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return prev

@router.get("/api/documents/{filename}/preview")
def preview_doc(filename: str, kb_id: int | None = Query(default=None, ge=1), user: dict = Depends(security.get_current_user)):
    kid = kb_id if kb_id is not None else kb.ensure_default_kb(user["id"])
    prev = kb.get_document_preview(user["id"], filename, kb_id=kid)
    if not prev:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return prev

@router.get("/api/kbs/{kb_id}/documents/{filename}/chunks")
def chunks_kb_doc(
    kb_id: int,
    filename: str,
    search: str = Query(default="", max_length=200),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    user: dict = Depends(security.get_current_user),
):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return kb.get_document_chunks(user["id"], filename, kb_id=kb_id, search=search, offset=offset, limit=limit)

@router.get("/api/documents/{filename}/chunks")
def chunks_doc(
    filename: str,
    kb_id: int | None = Query(default=None, ge=1),
    search: str = Query(default="", max_length=200),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    user: dict = Depends(security.get_current_user),
):
    kid = kb_id if kb_id is not None else kb.ensure_default_kb(user["id"])
    if not kb.get_kb(user["id"], kid):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return kb.get_document_chunks(user["id"], filename, kb_id=kid, search=search, offset=offset, limit=limit)

@router.delete("/api/kbs/{kb_id}/documents/{filename}")
def delete_kb_doc(kb_id: int, filename: str, user: dict = Depends(security.get_current_user)):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    deleted = kb.delete_document(user["id"], filename, kb_id=kb_id)
    if not deleted and not kb.get_document_preview(user["id"], filename, kb_id=kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return {"ok": True, "deleted_chunks": deleted}

@router.delete("/api/documents/{filename}")
def delete_doc(filename: str, kb_id: int | None = Query(default=None, ge=1), user: dict = Depends(security.get_current_user)):
    kid = kb_id if kb_id is not None else kb.ensure_default_kb(user["id"])
    if not kb.get_kb(user["id"], kid):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    deleted = kb.delete_document(user["id"], filename, kb_id=kid)
    if not deleted and not kb.get_document_preview(user["id"], filename, kb_id=kid):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return {"ok": True, "deleted_chunks": deleted}

@router.post("/api/kbs/{kb_id}/reindex")
def reindex_kb(kb_id: int, user: dict = Depends(security.get_current_user)):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    try:
        count = kb.reindex_kb(user["id"], kb_id=kb_id)
    except Exception as exc:
        config.logger.error("Re-index failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return {"ok": True, "chunks": count}

@router.post("/api/documents/reindex")
def reindex_all(kb_id: int | None = Query(default=None, ge=1), user: dict = Depends(security.get_current_user)):
    if kb_id is not None and not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    try:
        count = kb.reindex_kb(user["id"], kb_id=kb_id)
    except Exception as exc:
        config.logger.error("Re-index failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return {"ok": True, "chunks": count}

class MigrateRequest(BaseModel):
    target_model: str | None = Field(default=None, max_length=100)
    delete_old: bool = False

@router.get("/api/kbs/{kb_id}/collections")
def get_kb_collections(kb_id: int, user: dict = Depends(security.get_current_user)):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return {"items": kb.list_kb_collections(user["id"], kb_id)}

@router.post("/api/kbs/{kb_id}/migrate")
def migrate_kb(kb_id: int, body: MigrateRequest = MigrateRequest(), user: dict = Depends(security.get_current_user)):
    if not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    try:
        reports = kb.migrate_kb_embeddings(
            user["id"], kb_id=kb_id, target_model=body.target_model, delete_old=body.delete_old
        )
    except (ConnectionError, OSError) as exc:
        config.logger.error("Migration Ollama error: %s", exc)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("Migration failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return {"ok": True, "reports": reports}

@router.post("/api/documents/migrate")
def migrate_all(body: MigrateRequest = MigrateRequest(), user: dict = Depends(security.get_current_user)):
    try:
        reports = kb.migrate_kb_embeddings(
            user["id"], kb_id=None, target_model=body.target_model, delete_old=body.delete_old
        )
    except (ConnectionError, OSError) as exc:
        config.logger.error("Migration Ollama error: %s", exc)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("Migration failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return {"ok": True, "reports": reports}

@router.get("/api/jobs")
@router.get("/api/documents/jobs")
def list_jobs(kb_id: int | None = Query(default=None, ge=1), user: dict = Depends(security.get_current_user)):
    return {"items": kb.list_jobs(user["id"], kb_id=kb_id)}

@router.get("/api/jobs/{job_id}")
@router.get("/api/documents/jobs/{job_id}")
def get_job(job_id: str, user: dict = Depends(security.get_current_user)):
    job = kb.get_job(user["id"], job_id)
    if not job:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found.")
    return job
