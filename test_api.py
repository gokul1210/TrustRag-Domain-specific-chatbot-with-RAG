"""API tests for backend/: auth cookies/JWT, rate limiting, RBAC, strict user B vs user A isolation, upload, retrieval, SSE event order."""
import re
import pytest
from fastapi.testclient import TestClient
from backend import config, main
import core, ollama

@pytest.fixture(autouse=True)
def setup(tmp_path, monkeypatch):
    monkeypatch.setattr(core, "DB", str(tmp_path / "api_test.db"))
    monkeypatch.setattr(core, "CHROMA_DIR", str(tmp_path / "api_chroma"))
    core._INITIALIZED_DBS.clear()
    monkeypatch.setattr(core, "_reranker", lambda: None)
    monkeypatch.setattr(config, "MAX_UPLOAD_BYTES", 1024)
    monkeypatch.setattr(config, "LOGIN_MAX_ATTEMPTS", 3)
    monkeypatch.setattr(config, "LOGIN_LOCKOUT_SEC", 30)
    monkeypatch.setattr(ollama, "models", lambda: ["llama3.2", "nomic-embed-text:latest"])
    monkeypatch.setattr(
        ollama,
        "embed",
        lambda m, texts: [[t.lower().count("leave") + 0.1, t.lower().count("rag") + 0.1] for t in texts],
    )
    monkeypatch.setattr(
        ollama,
        "chat",
        lambda m, msgs, temp=0.2, fmt=None: iter(
            ['{"support": [1]}'] if fmt == "json" else ["Staff receive 12 leave days [1]."]
        ),
    )

client = TestClient(main.app)

def _auth_header(token):
    return {"Authorization": f"Bearer {token}"}

def test_swagger_docs_and_health():
    r = client.get("/docs")
    assert r.status_code == 200 and "Swagger" in r.text
    schema = client.get("/openapi.json").json()
    assert schema["info"]["title"] == "Domain Specific Chatbot with RAG"
    h = client.get("/api/health").json()
    assert h["status"] == "ok" and h["ollama_connected"] is True and h["ollama_status"] == "connected"

def test_cookie_and_jwt_auth_revocation_and_roles():
    c = TestClient(main.app)
    r1 = c.post("/api/auth/register", json={"username": "admin1", "password": "secret123"})
    assert r1.status_code == 201
    assert config.COOKIE_NAME in r1.cookies
    assert r1.json()["user"]["role"] == "admin"

    # Cookie works automatically without Authorization header
    me = c.get("/api/auth/me")
    assert me.status_code == 200 and me.json()["name"] == "admin1"

    r2 = client.post("/api/auth/register", json={"username": "user2", "password": "secret123"})
    assert r2.status_code == 201 and r2.json()["user"]["role"] == "user"
    u2 = r2.json()

    # Non-admin blocked from admin routes
    assert client.get("/api/admin/users", headers=_auth_header(u2["access_token"])).status_code == 403
    assert c.get("/api/admin/users").status_code == 200

    # Logout clears cookie and revokes JWT server-side
    assert c.post("/api/auth/logout").status_code == 200
    assert c.get("/api/auth/me").status_code == 401
    assert client.get("/api/auth/me", headers=_auth_header(r1.json()["access_token"])).status_code == 401

def test_login_rate_limiting():
    client.post("/api/auth/register", json={"username": "ratelimit_user", "password": "secret123"})
    for _ in range(3):
        r = client.post("/api/auth/login", json={"username": "ratelimit_user", "password": "wrong"})
        assert r.status_code == 401
    r_locked = client.post("/api/auth/login", json={"username": "ratelimit_user", "password": "secret123"})
    assert r_locked.status_code == 429 and "Retry-After" in r_locked.headers

def test_user_b_cannot_read_search_or_delete_user_a_data():
    ca, cb = TestClient(main.app), TestClient(main.app)
    tok_a = ca.post("/api/auth/register", json={"username": "userA", "password": "secret123"}).json()["access_token"]
    tok_b = cb.post("/api/auth/register", json={"username": "userB", "password": "secret123"}).json()["access_token"]
    ha, hb = _auth_header(tok_a), _auth_header(tok_b)

    kb_a = ca.post("/api/kbs", json={"name": "Secret A KB"}, headers=ha).json()["id"]
    up = ca.post(
        "/api/documents/upload",
        files={"file": ("secret_leave.txt", b"Secret annual leave allowance is 25 days.", "text/plain")},
        data={"kb_id": str(kb_a), "background": "false"},
        headers=ha,
    )
    assert up.status_code == 200

    chat_a = ca.post(
        "/api/chat",
        json={"question": "What is the secret annual leave?", "mode": "Documents", "threshold": 0.1, "kb_id": kb_a},
        headers=ha,
    ).json()
    cid_a = chat_a["chat_id"]

    eval_a = ca.post(
        "/api/eval/retrieval",
        json={"tests": [{"question": "secret leave", "doc": "secret_leave.txt"}], "k": 2, "kb_id": kb_a},
        headers=ha,
    )
    assert eval_a.status_code == 200

    # User B cannot read User A's KBs, docs, previews, chunks, or delete them
    assert cb.get("/api/kbs", headers=hb).json()["items"][0]["id"] != kb_a
    assert cb.get(f"/api/kbs/{kb_a}/documents", headers=hb).status_code == 404
    assert cb.get(f"/api/kbs/{kb_a}/documents/secret_leave.txt/preview", headers=hb).status_code == 404
    assert cb.get(f"/api/kbs/{kb_a}/documents/secret_leave.txt/chunks", headers=hb).status_code == 404
    assert cb.delete(f"/api/kbs/{kb_a}/documents/secret_leave.txt", headers=hb).status_code == 404
    assert cb.delete(f"/api/kbs/{kb_a}", headers=hb).status_code == 404

    # User B cannot read, search, rename, regenerate, or delete User A's chats
    assert cb.get(f"/api/chats/{cid_a}", headers=hb).status_code == 404
    assert cb.get("/api/chats?q=secret", headers=hb).json()["items"] == []
    assert cb.patch(f"/api/chats/{cid_a}", json={"title": "Hacked"}, headers=hb).status_code == 404
    assert cb.delete(f"/api/chats/{cid_a}", headers=hb).status_code == 404
    assert cb.post("/api/chat", json={"chat_id": cid_a, "question": "hi"}, headers=hb).status_code == 404

    # User B retrieval/chat/eval/analytics see zero of User A's documents or stats
    chat_b = cb.post("/api/chat", json={"question": "secret annual leave", "mode": "Documents", "threshold": 0.1}, headers=hb).json()
    assert chat_b["route"] == "fallback" and chat_b["sources"] == []
    assert cb.get("/api/eval/runs", headers=hb).json()["items"] == []
    assert cb.get("/api/analytics", headers=hb).json()["documents"] == 0

def test_upload_validation_and_size_limits():
    t1 = client.post("/api/auth/register", json={"username": "upuser", "password": "secret123"}).json()["access_token"]
    r_ext = client.post(
        "/api/documents/upload",
        files={"file": ("virus.exe", b"mz", "application/octet-stream")},
        data={"background": "false"},
        headers=_auth_header(t1),
    )
    assert r_ext.status_code == 400
    r_big = client.post(
        "/api/documents/upload",
        files={"file": ("big.txt", b"x" * 2048, "text/plain")},
        data={"background": "false"},
        headers=_auth_header(t1),
    )
    assert r_big.status_code == 413

def test_chat_sse_event_order_regenerate_edit_and_models(monkeypatch):
    t1 = client.post("/api/auth/register", json={"username": "chatter", "password": "secret123"}).json()["access_token"]
    h1 = _auth_header(t1)
    kb1 = client.get("/api/kbs", headers=h1).json()["items"][0]["id"]
    client.post(
        f"/api/kbs/{kb1}/documents",
        files={"file": ("leave.txt", b"Staff leave policy grants 12 annual leave days.", "text/plain")},
        data={"background": "false"},
        headers=h1,
    )

    with client.stream(
        "POST",
        "/api/chat/stream",
        json={"question": "How many leave days?", "mode": "Documents", "threshold": 0.1, "kb_id": kb1},
        headers=h1,
    ) as resp:
        assert resp.status_code == 200
        body = "".join(resp.iter_text())

    events = re.findall(r"^event:\s*(\S+)", body, flags=re.MULTILINE)
    assert events[0] == "route"
    assert events[1] == "sources"
    assert "tokens" in events
    assert events[-2] == "evidence_check"
    assert events[-1] == "done"

    cid = client.get("/api/chats", headers=h1).json()["items"][0]["id"]
    client.post("/api/chat", json={"chat_id": cid, "question": "Second turn?", "mode": "Documents", "threshold": 0.1, "kb_id": kb1}, headers=h1)
    client.post("/api/chat", json={"chat_id": cid, "regenerate": True, "mode": "Documents", "threshold": 0.1, "kb_id": kb1}, headers=h1)
    msgs = client.get(f"/api/chats/{cid}", headers=h1).json()["messages"]
    assert len(msgs) == 4
    client.post("/api/chat", json={"chat_id": cid, "question": "Edited second question?", "edit_message_id": msgs[2]["id"], "mode": "Documents", "threshold": 0.1, "kb_id": kb1}, headers=h1)
    after = client.get(f"/api/chats/{cid}", headers=h1).json()["messages"]
    assert len(after) == 4 and after[2]["text"] == "Edited second question?"

    # Active model get/set + Ollama down error clarity
    assert client.put("/api/models/active", json={"model": "llama3.2"}, headers=h1).status_code == 200
    assert client.get("/api/models/active", headers=h1).json()["active_model"] == "llama3.2"
    assert client.put("/api/models/active", json={"model": "missing:99b"}, headers=h1).status_code == 404

    monkeypatch.setattr(ollama, "models", lambda: None)
    assert client.get("/api/models/health", headers=h1).json()["status"] == "disconnected"
    assert client.post("/api/chat", json={"question": "hi"}, headers=h1).status_code == 503


def test_deployment_health_proxy_cookies_data_dir_and_remote_ollama(tmp_path, monkeypatch):
    import kb

    # 1. GET /health verifies DB & Ollama without exposing secrets or paths
    hr = client.get("/health")
    assert hr.status_code == 200
    hjson = hr.json()
    assert hjson == {"status": "ok", "database": "connected", "ollama": "connected"}

    # 2. Reverse-proxy TLS auto-upgrades cookie Secure flag without breaking local HTTP
    monkeypatch.setattr(config, "COOKIE_SECURE", "auto")
    r_http = client.post("/api/auth/register", json={"username": "proxyuser", "password": "secret123"})
    assert r_http.status_code == 201
    assert "Secure" not in r_http.headers.get("set-cookie", "")

    r_https = client.post(
        "/api/auth/login",
        json={"username": "proxyuser", "password": "secret123"},
        headers={"X-Forwarded-Proto": "https"},
    )
    assert r_https.status_code == 200
    assert "Secure" in r_https.headers.get("set-cookie", "")

    # 3. Persistent data dir helper & remote Ollama auth header helper
    monkeypatch.setattr(core, "CHROMA_DIR", None)
    monkeypatch.delenv("TRUSTRAG_CHROMA_DIR", raising=False)
    monkeypatch.delenv("TRUSTRAG_DB", raising=False)
    monkeypatch.setenv("TRUSTRAG_DATA_DIR", str(tmp_path / "persisted_vol"))
    assert "persisted_vol" in kb.chroma_dir()

    monkeypatch.setenv("OLLAMA_API_KEY", "secret-remote-ollama-key")
    hdrs = ollama._auth_headers()
    assert hdrs["Authorization"] == "Bearer secret-remote-ollama-key"
    assert ollama._safe_target("https://user:pass@ollama.example.com:443/v1") == "https://ollama.example.com:443"
    assert ollama.is_local_url("https://ollama.example.com") is False
    assert ollama.is_local_url("http://localhost:11434") is True

    # 4. Platform /health returns 503 when database connectivity fails
    monkeypatch.setattr(core, "db", lambda: (_ for _ in ()).throw(RuntimeError("db down")))
    assert client.get("/health").status_code == 503
