"""Evaluation router: retrieval comparison, multi-passage Recall@K, RAGAS, CSV upload & export."""
import csv, io, json
from typing import Literal
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from pydantic import BaseModel, Field
import core, kb
from backend import config, security
from backend.routers.chat import resolve_chat_model

router = APIRouter(tags=["Evaluation"])

class EvalRowInput(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)
    doc: str | None = Field(default=None, max_length=260)
    page: str | int | None = None
    relevant_passages: str | list | None = None
    reference: str | None = Field(default=None, max_length=4000)

class EvalRequest(BaseModel):
    tests: list[EvalRowInput] = Field(..., min_length=1, max_length=200)
    k: int = Field(default=4, ge=1, le=20)
    method: Literal["Vector", "BM25", "Hybrid", "Hybrid + rerank"] = "Hybrid + rerank"
    methods: list[Literal["Vector", "BM25", "Hybrid", "Hybrid + rerank"]] | None = None
    kb_id: int | None = Field(default=None, ge=1)
    model: str | None = Field(default=None, max_length=100)
    use_ragas: bool = True

@router.post("/api/eval/retrieval")
def eval_retrieval(body: EvalRequest, user: dict = Depends(security.get_current_user)):
    if body.kb_id is not None and not kb.get_kb(user["id"], body.kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    rows = [t.model_dump(exclude_none=True) for t in body.tests]
    methods = body.methods or ["Vector", "BM25", "Hybrid", "Hybrid + rerank"]
    runs = []
    try:
        for m in methods:
            res = core.evaluate(user["id"], rows, method=m, k=body.k, kb_id=body.kb_id)
            eid = core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)", (user["id"], body.kb_id, json.dumps(res)))
            runs.append({"id": eid, **res})
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("Retrieval evaluation error: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return {"runs": runs}

@router.post("/api/eval/rag")
def eval_rag(body: EvalRequest, user: dict = Depends(security.get_current_user)):
    if body.kb_id is not None and not kb.get_kb(user["id"], body.kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    rows = [t.model_dump(exclude_none=True) for t in body.tests]
    model = resolve_chat_model(user, body.model)
    try:
        res = core.evaluate_rag(
            user["id"], rows, method=body.method, k=body.k,
            chat_model=model, use_ragas=body.use_ragas, kb_id=body.kb_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("RAG evaluation error: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    eid = core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)", (user["id"], body.kb_id, json.dumps(res)))
    return {"id": eid, **res}

@router.post("/api/eval/upload")
async def eval_upload(
    file: UploadFile = File(...),
    mode: Literal["retrieval", "rag"] = Form("retrieval"),
    k: int = Form(4, ge=1, le=20),
    method: Literal["Vector", "BM25", "Hybrid", "Hybrid + rerank"] = Form("Hybrid + rerank"),
    use_ragas: bool = Form(True),
    kb_id: int | None = Form(None),
    model: str | None = Form(None),
    user: dict = Depends(security.get_current_user),
):
    if kb_id is not None and not kb.get_kb(user["id"], kb_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    raw = await file.read(config.MAX_UPLOAD_BYTES + 1)
    if len(raw) > config.MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="CSV file exceeds size limit.")
    try:
        tests = list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"))))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid UTF-8 CSV file.") from exc
    if not tests:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Evaluation CSV contains no rows.")
    if mode == "retrieval":
        runs = []
        try:
            for m in ["Vector", "BM25", "Hybrid", "Hybrid + rerank"]:
                res = core.evaluate(user["id"], tests, method=m, k=k, kb_id=kb_id)
                eid = core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)", (user["id"], kb_id, json.dumps(res)))
                runs.append({"id": eid, **res})
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        except Exception as exc:
            config.logger.error("CSV retrieval eval error: %s", exc)
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
        return {"runs": runs}
    chosen_model = resolve_chat_model(user, model)
    try:
        res = core.evaluate_rag(
            user["id"], tests, method=method, k=k, chat_model=chosen_model, use_ragas=use_ragas, kb_id=kb_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        config.logger.error("CSV RAG eval error: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    eid = core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)", (user["id"], kb_id, json.dumps(res)))
    return {"id": eid, **res}

@router.get("/api/eval/runs")
def eval_runs(user: dict = Depends(security.get_current_user)):
    rows = core.run("SELECT id,kb_id,result,ts FROM evals WHERE uid=? ORDER BY id DESC LIMIT 100", (user["id"],))
    items = []
    for eid, kb_id, raw, ts in rows:
        data = json.loads(raw)
        items.append({"id": eid, "kb_id": kb_id, "run_at": ts, **data})
    return {"items": items}

@router.get("/api/eval/export")
def eval_export(user: dict = Depends(security.get_current_user)):
    rows = core.run("SELECT result,ts FROM evals WHERE uid=? ORDER BY id DESC", (user["id"],))
    summary_rows = [{k: v for k, v in {"run_at": ts, **json.loads(r)}.items() if k != "details"} for r, ts in rows]
    out = io.StringIO()
    if summary_rows:
        fieldnames = list(dict.fromkeys(k for row in summary_rows for k in row.keys()))
        w = csv.DictWriter(out, fieldnames, extrasaction="ignore")
        w.writeheader()
        w.writerows(summary_rows)
    return Response(
        content=out.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="evaluation.csv"'},
    )
