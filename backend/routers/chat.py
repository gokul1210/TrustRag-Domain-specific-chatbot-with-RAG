"""Chat streaming (SSE: route -> sources -> tokens -> evidence_check -> done) & conversations router."""
import asyncio, json, time, uuid
from typing import Literal
import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
import core, kb, ollama
from backend import config, security

router = APIRouter(tags=["Chat"])

class ChatCreate(BaseModel):
    title: str = Field(default="New chat", min_length=1, max_length=120)
    kb_id: int | None = Field(default=None, ge=1)

class ChatPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    kb_id: int | None = Field(default=None, ge=1)

class ChatAskRequest(BaseModel):
    chat_id: int | None = Field(default=None, ge=1)
    question: str = Field(default="", max_length=8000)
    mode: Literal["Auto", "Documents", "General"] = "Auto"
    threshold: float = Field(default=0.55, ge=0.0, le=1.0)
    top_k: int = Field(default=4, ge=1, le=20)
    use_rerank: bool = True
    model: str | None = Field(default=None, max_length=100)
    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    kb_id: int | None = Field(default=None, ge=1)
    regenerate: bool = False
    edit_message_id: int | None = Field(default=None, ge=1)
    verify_evidence: bool = True

class StopRequest(BaseModel):
    stream_id: str = Field(..., min_length=4, max_length=64)

def _format_message_row(row) -> dict:
    mid, role, text, route, raw_sources, ts = row
    parsed = json.loads(raw_sources or "[]")
    checks = []
    sources = parsed
    if isinstance(parsed, dict):
        checks = parsed.get("checks", [])
        sources = parsed.get("sources", [])
    return {"id": mid, "role": role, "text": text, "route": route, "sources": sources, "checks": checks, "ts": ts}

def resolve_chat_model(user: dict, requested: str | None) -> str:
    if requested and requested.strip():
        return requested.strip()
    pref = (user.get("settings") or {}).get("default_model")
    installed = ollama.models()
    if installed is None:
        return pref or core.MODEL
    chat_models = [m for m in installed if "embed" not in m.lower()]
    if pref and pref in chat_models:
        return pref
    if core.MODEL in chat_models:
        return core.MODEL
    return chat_models[0] if chat_models else (pref or core.MODEL)

def _validate_ollama_model(model: str) -> None:
    installed = ollama.models()
    if installed is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Ollama AI service is disconnected ({ollama.last_error() or ollama._safe_target(ollama._base_url())}). Check OLLAMA_URL / OLLAMA_API_KEY.",
        )
    if installed and not any(m == model or m.split(":")[0] == model.split(":")[0] and ":" not in model for m in installed):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Ollama model '{model}' is not pulled. Run: ollama pull {model}",
        )

@router.get("/api/chats")
@router.get("/api/chat/conversations")
def list_chats(
    q: str = Query(default="", max_length=200),
    kb_id: int | None = Query(default=None, ge=1),
    user: dict = Depends(security.get_current_user),
):
    like = f"%{q.strip()}%"
    if kb_id is not None:
        rows = core.run(
            """SELECT id,title,kb_id,created_at,updated_at FROM chats
               WHERE uid=? AND kb_id=? AND (title LIKE ? OR id IN (
                 SELECT m.chat FROM messages m JOIN chats c ON c.id=m.chat WHERE c.uid=? AND m.text LIKE ?
               ))
               ORDER BY id DESC LIMIT 100""",
            (user["id"], kb_id, like, user["id"], like),
        )
    else:
        rows = core.run(
            """SELECT id,title,kb_id,created_at,updated_at FROM chats
               WHERE uid=? AND (title LIKE ? OR id IN (
                 SELECT m.chat FROM messages m JOIN chats c ON c.id=m.chat WHERE c.uid=? AND m.text LIKE ?
               ))
               ORDER BY id DESC LIMIT 100""",
            (user["id"], like, user["id"], like),
        )
    return {
        "items": [
            {"id": r[0], "title": r[1], "kb_id": r[2], "created_at": r[3], "updated_at": r[4]}
            for r in rows
        ]
    }

@router.post("/api/chats", status_code=status.HTTP_201_CREATED)
@router.post("/api/chat/conversations", status_code=status.HTTP_201_CREATED)
def create_chat(body: ChatCreate, user: dict = Depends(security.get_current_user)):
    if body.kb_id is not None and not kb.get_kb(user["id"], body.kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    cid = core.run("INSERT INTO chats(uid,title,kb_id) VALUES(?,?,?)", (user["id"], body.title.strip(), body.kb_id))
    row = core.run("SELECT id,title,kb_id,created_at,updated_at FROM chats WHERE id=? AND uid=?", (cid, user["id"]))[0]
    return {"id": row[0], "title": row[1], "kb_id": row[2], "created_at": row[3], "updated_at": row[4], "messages": []}

@router.get("/api/chats/{chat_id}")
@router.get("/api/chat/conversations/{chat_id}")
def get_chat(chat_id: int, user: dict = Depends(security.get_current_user)):
    rows = core.run("SELECT id,title,kb_id,created_at,updated_at FROM chats WHERE id=? AND uid=?", (chat_id, user["id"]))
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")
    r = rows[0]
    msgs = core.run(
        """SELECT m.id,m.role,m.text,m.route,m.sources,m.ts
           FROM messages m JOIN chats c ON c.id=m.chat
           WHERE m.chat=? AND c.uid=? ORDER BY m.id""",
        (chat_id, user["id"]),
    )
    return {
        "id": r[0], "title": r[1], "kb_id": r[2], "created_at": r[3], "updated_at": r[4],
        "messages": [_format_message_row(m) for m in msgs],
    }

@router.patch("/api/chats/{chat_id}")
@router.patch("/api/chat/conversations/{chat_id}")
def patch_chat(chat_id: int, body: ChatPatch, user: dict = Depends(security.get_current_user)):
    rows = core.run("SELECT id,title,kb_id FROM chats WHERE id=? AND uid=?", (chat_id, user["id"]))
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")
    if body.kb_id is not None and not kb.get_kb(user["id"], body.kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    new_title = body.title.strip() if body.title is not None else rows[0][1]
    new_kb = body.kb_id if "kb_id" in body.model_fields_set else rows[0][2]
    core.run("UPDATE chats SET title=?, kb_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND uid=?",
             (new_title, new_kb, chat_id, user["id"]))
    return get_chat(chat_id, user)

@router.delete("/api/chats/{chat_id}")
@router.delete("/api/chat/conversations/{chat_id}")
def delete_chat(chat_id: int, user: dict = Depends(security.get_current_user)):
    if not core.run("SELECT 1 FROM chats WHERE id=? AND uid=?", (chat_id, user["id"])):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")
    core.run("DELETE FROM messages WHERE chat=? AND chat IN (SELECT id FROM chats WHERE uid=?)", (chat_id, user["id"]))
    core.run("DELETE FROM chats WHERE id=? AND uid=?", (chat_id, user["id"]))
    return {"ok": True}

def _prepare_chat_turn(uid: int, body: ChatAskRequest) -> tuple[int, list[tuple[str, str]], str, list[int]]:
    if body.kb_id is not None and not kb.get_kb(uid, body.kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    chat_id = body.chat_id
    delete_ids = []
    if chat_id is not None:
        if not core.run("SELECT 1 FROM chats WHERE id=? AND uid=?", (chat_id, uid)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found.")
        msgs = core.run(
            "SELECT m.id,m.role,m.text FROM messages m JOIN chats c ON c.id=m.chat WHERE m.chat=? AND c.uid=? ORDER BY m.id",
            (chat_id, uid),
        )
        if body.edit_message_id is not None:
            if not body.question.strip():
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Question is required.")
            idx = next((i for i, m in enumerate(msgs) if m[0] == body.edit_message_id and m[1] == "user"), None)
            if idx is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Editable user message not found.")
            delete_ids = [m[0] for m in msgs[idx:]]
            past = [(m[1], m[2]) for m in msgs[:idx]]
            question = body.question.strip()
        elif body.regenerate:
            last_user_idx = next((i for i in range(len(msgs) - 1, -1, -1) if msgs[i][1] == "user"), None)
            if last_user_idx is None:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No user message to regenerate.")
            delete_ids = [m[0] for m in msgs[last_user_idx:]]
            past = [(m[1], m[2]) for m in msgs[:last_user_idx]]
            question = msgs[last_user_idx][2]
        else:
            if not body.question.strip():
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Question is required.")
            past = [(m[1], m[2]) for m in msgs]
            question = body.question.strip()
    else:
        if not body.question.strip():
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Question is required.")
        past = []
        question = body.question.strip()
    return chat_id or 0, past, question, delete_ids

def _commit_chat_turn(
    uid: int, chat_id: int, question: str, answer_text: str, route: str,
    sources: list, checks: list, model: str, seconds: float,
    kb_id: int | None, delete_ids: list[int],
) -> tuple[int, int]:
    if not chat_id:
        chat_id = core.run("INSERT INTO chats(uid,title,kb_id) VALUES(?,?,?)", (uid, question[:45], kb_id))
    for mid in delete_ids:
        core.run("DELETE FROM messages WHERE id=? AND chat=?", (mid, chat_id))
    core.save(chat_id, "user", question)
    payload = {"sources": sources, "checks": checks} if checks else sources
    msg_id = core.run(
        "INSERT INTO messages(chat,role,text,route,sources) VALUES(?,?,?,?,?)",
        (chat_id, "assistant", answer_text, route, json.dumps(payload)),
    )
    core.run("UPDATE chats SET updated_at=CURRENT_TIMESTAMP WHERE id=? AND uid=?", (chat_id, uid))
    core.run("INSERT INTO stats(uid,route,model,seconds) VALUES(?,?,?,?)", (uid, route, model, seconds))
    return chat_id, msg_id

@router.post("/api/chat/stop")
def stop_chat(body: StopRequest, user: dict = Depends(security.get_current_user)):
    return {"stopped": security.stop_stream(body.stream_id), "stream_id": body.stream_id}

@router.post("/api/chat")
def chat_sync(body: ChatAskRequest, user: dict = Depends(security.get_current_user)):
    chat_id, past, question, delete_ids = _prepare_chat_turn(user["id"], body)
    model = resolve_chat_model(user, body.model)
    _validate_ollama_model(model)
    t0 = time.time()
    security.begin_generation()
    try:
        stream, route, sources = core.answer(
            user["id"], question, past, mode=body.mode, threshold=body.threshold,
            model=model, temperature=body.temperature, kb_id=body.kb_id,
            top_k=body.top_k, use_rerank=body.use_rerank,
        )
        text = "".join(stream).strip() or core.FALLBACK
        if core.FALLBACK in text:
            route, sources = "fallback", []
        seconds = time.time() - t0
        checks = core.verify(text, sources, model=model) if (body.verify_evidence and sources) else []
    except HTTPException:
        raise
    except (ConnectionError, OSError) as exc:
        config.logger.error("Ollama connection error in /api/chat: %s", exc)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.exception("Chat failure in /api/chat")
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    finally:
        security.end_generation()

    chat_id, msg_id = _commit_chat_turn(
        user["id"], chat_id, question, text, route, sources, checks, model, seconds, body.kb_id, delete_ids
    )
    return {
        "chat_id": chat_id, "message_id": msg_id, "model": model, "route": route,
        "text": text, "sources": sources, "checks": checks, "seconds": round(seconds, 3),
    }

@router.post("/api/chat/stream")
async def chat_stream(body: ChatAskRequest, request: Request, user: dict = Depends(security.get_current_user)):
    """Stream answer over SSE in exact order: route -> sources -> tokens -> evidence_check -> done."""
    chat_id, past, question, delete_ids = _prepare_chat_turn(user["id"], body)
    model = resolve_chat_model(user, body.model)
    _validate_ollama_model(model)
    stream_id = uuid.uuid4().hex
    stop_event = security.register_stream(stream_id)

    def _sse(event: str, data: dict) -> str:
        return f"event: {event}\ndata: {json.dumps(data)}\n\n"

    async def event_gen():
        t0 = time.time()
        security.begin_generation()
        try:
            try:
                stream, route, sources = await anyio.to_thread.run_sync(
                    lambda: core.answer(
                        user["id"], question, past, mode=body.mode, threshold=body.threshold,
                        model=model, temperature=body.temperature, kb_id=body.kb_id,
                        top_k=body.top_k, use_rerank=body.use_rerank,
                    )
                )
            except Exception as exc:
                config.logger.error("Answer retrieval/init error: %s", exc)
                yield _sse("error", {"detail": str(exc)})
                return

            yield _sse("route", {"route": route, "chat_id": chat_id or None, "model": model, "stream_id": stream_id})
            yield _sse("sources", {"sources": sources})

            chunks = []
            stopped = False
            sentinel = object()
            it = iter(stream)
            try:
                while True:
                    if stop_event.is_set() or await request.is_disconnected():
                        stopped = True
                        break
                    token = await anyio.to_thread.run_sync(next, it, sentinel)
                    if token is sentinel:
                        break
                    if token:
                        chunks.append(token)
                        yield _sse("tokens", {"delta": token})
                        await asyncio.sleep(0)
            except Exception as exc:
                config.logger.error("Streaming token error: %s", exc)
                yield _sse("error", {"detail": str(exc)})
                return

            if stopped:
                return

            text = "".join(chunks).strip() or core.FALLBACK
            final_route = "fallback" if core.FALLBACK in text else route
            final_sources = [] if final_route == "fallback" else sources
            seconds = time.time() - t0
            checks = (
                await anyio.to_thread.run_sync(core.verify, text, final_sources, model)
                if (body.verify_evidence and final_sources) else []
            )
            yield _sse(
                "evidence_check",
                {
                    "checks": checks,
                    "judgement_note": "Judged by the local model. It can be wrong, so check the passages.",
                },
            )
            saved_chat_id, msg_id = _commit_chat_turn(
                user["id"], chat_id, question, text, final_route, final_sources, checks,
                model, seconds, body.kb_id, delete_ids,
            )
            yield _sse(
                "done",
                {
                    "chat_id": saved_chat_id, "message_id": msg_id, "route": final_route,
                    "sources": final_sources, "checks": checks, "seconds": round(seconds, 3),
                },
            )
        finally:
            security.unregister_stream(stream_id)
            security.end_generation()

    return StreamingResponse(event_gen(), media_type="text/event-stream")
