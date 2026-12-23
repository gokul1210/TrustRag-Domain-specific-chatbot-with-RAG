"""Analytics router: per-user usage, latency, documents, and route statistics."""
from fastapi import APIRouter, Depends
import core, kb
from backend import security

router = APIRouter(tags=["Analytics"])

@router.get("/api/analytics")
def get_analytics(user: dict = Depends(security.get_current_user)):
    uid = user["id"]
    rows = core.run("SELECT route,model,seconds,date(ts) FROM stats WHERE uid=?", (uid,))
    by_route, by_model, per_day = {}, {}, {}
    for route, model_name, _, day in rows:
        by_route[route] = by_route.get(route, 0) + 1
        by_model[model_name] = by_model.get(model_name, 0) + 1
        per_day[day] = per_day.get(day, 0) + 1
    kbs_list = kb.list_kbs(uid)
    doc_count = core.run("SELECT COUNT(*) FROM documents WHERE uid=? AND status='ready'", (uid,))[0][0]
    chunk_count = core.run("SELECT COUNT(*) FROM chunks WHERE uid=?", (uid,))[0][0]
    chat_count = core.run("SELECT COUNT(*) FROM chats WHERE uid=?", (uid,))[0][0]
    eval_count = core.run("SELECT COUNT(*) FROM evals WHERE uid=?", (uid,))[0][0]
    avg_sec = round(sum(r[2] for r in rows) / len(rows), 2) if rows else None
    return {
        "answers_generated": len(rows),
        "documents": doc_count,
        "knowledge_bases": len(kbs_list),
        "chunks": chunk_count,
        "chats": chat_count,
        "eval_runs": eval_count,
        "avg_response_seconds": avg_sec,
        "by_route": by_route,
        "by_model": by_model,
        "per_day": per_day,
    }
