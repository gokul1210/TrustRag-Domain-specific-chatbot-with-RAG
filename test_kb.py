"""Tests for Stage 3: multiple knowledge bases, ChromaDB, structure-aware chunking, preview, chunk viewer, background indexing, migrations."""
import sqlite3, time
import numpy as np
import pytest
import core, kb, ollama

@pytest.fixture(autouse=True)
def setup(tmp_path, monkeypatch):
    monkeypatch.setattr(core, "DB", str(tmp_path / "kb_test.db"))
    monkeypatch.setattr(core, "CHROMA_DIR", str(tmp_path / "chroma"))
    core._INITIALIZED_DBS.clear()
    monkeypatch.setattr(core, "_reranker", lambda: None)
    monkeypatch.setattr(
        ollama,
        "embed",
        lambda m, texts: [
            [t.lower().count("hr") + t.lower().count("leave") + 0.1,
             t.lower().count("eng") + t.lower().count("code") + 0.1]
            for t in texts
        ],
    )

def _uid(name="alice"):
    core.register(name, "secret123")
    return core.login(name, "secret123")

def test_multiple_kbs_and_strict_isolation():
    a, b = _uid("alice"), _uid("bob")
    kb_hr = kb.create_kb(a, "HR Policies", "Leave and payroll", chunk_size=100, chunk_overlap=20)
    kb_eng = kb.create_kb(a, "Engineering", "Architecture docs", chunk_size=120, chunk_overlap=20)
    kb.index_document(a, "leave.txt", b"hr leave policy grants 15 leave days", kb_id=kb_hr["id"])
    kb.index_document(a, "arch.md", b"# Architecture\n\neng code deployment guide", kb_id=kb_eng["id"])

    hits_hr, _ = core.retrieve(a, "leave policy", method="Vector", kb_id=kb_hr["id"])
    assert [h["doc"] for h in hits_hr] == ["leave.txt"]
    hits_eng, _ = core.retrieve(a, "code deployment", method="Vector", kb_id=kb_eng["id"])
    assert [h["doc"] for h in hits_eng] == ["arch.md"]

    # Bob must never see Alice's KBs, chunks, previews, or search results
    assert all(item["name"] != "HR Policies" for item in kb.list_kbs(b))
    assert kb.get_kb(b, kb_hr["id"]) is None
    assert kb.get_document_preview(b, "leave.txt", kb_id=kb_hr["id"]) is None
    assert kb.get_document_chunks(b, "leave.txt", kb_id=kb_hr["id"])["total"] == 0
    with pytest.raises(ValueError):
        core.retrieve(b, "leave", kb_id=kb_hr["id"])

    assert kb.delete_kb(a, kb_hr["id"]) is True
    assert kb.get_kb(a, kb_hr["id"]) is None
    assert kb.list_documents(a, kb_id=kb_hr["id"]) == []

def test_structure_aware_chunking_and_overlap():
    md = (
        "# Introduction\n\n"
        + ("First section prose about architecture. " * 12).strip()
        + "\n\n## Code Example\n\n```python\ndef hello():\n    return 'world'\n```\n\n"
        + ("Second section prose about deployment. " * 12).strip()
    )
    parts = kb.structure_chunk(md, size=60, overlap=10)
    assert len(parts) >= 2
    assert any(p["heading"] == "Introduction" for p in parts)
    assert any("def hello():" in p["text"] and "```" in p["text"] for p in parts)
    # Code fence should remain intact inside a single chunk
    code_chunks = [p["text"] for p in parts if "def hello()" in p["text"]]
    assert len(code_chunks) == 1 and code_chunks[0].count("```") == 2

def test_preview_chunk_viewer_and_background_indexing():
    a = _uid("worker")
    kb_id = kb.ensure_default_kb(a)
    data = b"# Policy\n\nEmployees get twenty annual leave days.\n\n## Remote Work\n\nRemote work is allowed two days per week."
    job_id = kb.start_background_indexing(a, "handbook.md", data, kb_id=kb_id, chunk_size=40, chunk_overlap=5)
    deadline = time.time() + 10
    job = None
    while time.time() < deadline:
        job = kb.get_job(a, job_id)
        if job and job["status"] in ("completed", "failed"):
            break
        time.sleep(0.05)
    assert job and job["status"] == "completed" and job["progress"] == 1.0

    prev = kb.get_document_preview(a, "handbook.md", kb_id=kb_id)
    assert prev and prev["status"] == "ready" and "Remote Work" in prev["text"]

    chunks = kb.get_document_chunks(a, "handbook.md", kb_id=kb_id, search="Remote")
    assert chunks["total"] >= 1
    assert any("Remote work" in c["text"] for c in chunks["chunks"])

    # Verify ChromaDB collection actually contains the vectors
    sims = kb.query_chroma(a, [kb_id], np.array([1.0, 0.1], dtype=np.float32), n_results=5)
    assert len(sims) == chunks["total"]

def test_legacy_db_migration_preserves_data(tmp_path, monkeypatch):
    legacy_db = tmp_path / "legacy.db"
    con = sqlite3.connect(legacy_db)
    con.executescript("""
    CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT UNIQUE, salt BLOB, pw BLOB);
    CREATE TABLE chunks(id INTEGER PRIMARY KEY, uid INT, doc TEXT, page INT, text TEXT, vec BLOB, model TEXT);
    CREATE TABLE chats(id INTEGER PRIMARY KEY, uid INT, title TEXT);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, chat INT, role TEXT, text TEXT, route TEXT, sources TEXT, ts TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE stats(id INTEGER PRIMARY KEY, uid INT, route TEXT, model TEXT, seconds REAL, ts TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE evals(id INTEGER PRIMARY KEY, uid INT, result TEXT, ts TEXT DEFAULT CURRENT_TIMESTAMP);
    """)
    salt = b"0123456789abcdef"
    pw = core._hash("secret123", salt)
    con.execute("INSERT INTO users(id,name,salt,pw) VALUES(1,'legacy',?,?)", (salt, pw))
    vec = np.array([1.0, 0.1], dtype=np.float32)
    vec = vec / np.linalg.norm(vec)
    con.execute(
        "INSERT INTO chunks(id,uid,doc,page,text,vec,model) VALUES(1,1,'old.txt',1,'legacy hr leave record',?,?)",
        (vec.tobytes(), core.EMBED_MODEL),
    )
    con.execute("INSERT INTO chats(id,uid,title) VALUES(1,1,'Old Chat')")
    con.execute("INSERT INTO messages(chat,role,text) VALUES(1,'user','hello')")
    con.commit()
    con.close()

    monkeypatch.setattr(core, "DB", str(legacy_db))
    monkeypatch.setattr(core, "CHROMA_DIR", str(tmp_path / "legacy_chroma"))
    core._INITIALIZED_DBS.clear()

    assert core.login("legacy", "secret123") == 1
    kbs = kb.list_kbs(1)
    assert len(kbs) == 1 and kbs[0]["chunk_count"] == 1
    docs = kb.list_documents(1, kb_id=kbs[0]["id"])
    assert len(docs) == 1 and docs[0]["filename"] == "old.txt"
    hits, _ = core.retrieve(1, "hr leave", method="Vector")
    assert len(hits) == 1 and hits[0]["doc"] == "old.txt"
    assert core.run("SELECT title FROM chats WHERE id=1") == [("Old Chat",)]

def test_kb_ui_preview_and_chunk_viewer(tmp_path, monkeypatch):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import json, threading
    from streamlit.testing.v1 import AppTest

    class Fake(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def reply(self, *items):
            self.send_response(200)
            self.end_headers()
            self.wfile.write("\n".join(map(json.dumps, items)).encode())
        def do_GET(self):
            self.reply({"models": [{"name": "qwen2.5:0.5b"}, {"name": "nomic-embed-text:latest"}]})
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/embed":
                return self.reply({"embeddings": [[1.0, 0.5] for _ in body["input"]]})
            self.reply({"message": {"content": "ok"}})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        monkeypatch.setattr(ollama, "URL", f"http://127.0.0.1:{server.server_port}")
        monkeypatch.setattr(core, "DB", str(tmp_path / "ui_kb.db"))
        monkeypatch.setattr(core, "CHROMA_DIR", str(tmp_path / "ui_kb_chroma"))
        core._INITIALIZED_DBS.clear()
        uid = _uid("uikb")
        kb_id = kb.ensure_default_kb(uid)
        kb.index_document(uid, "guide.md", b"# Guide\n\nTrustRAG uses ChromaDB.", kb_id=kb_id)

        at = AppTest.from_file("app.py", default_timeout=30)
        at.session_state["uid"] = uid
        at.run()
        at.radio[0].set_value("Knowledge base").run()
        assert not at.exception and not at.error
        [b for b in at.button if b.label == "Preview"][0].click().run()
        assert any("Document preview: guide.md" in s.value for s in at.subheader)
        [b for b in at.button if b.label == "Chunks"][0].click().run()
        assert any("Chunk viewer: guide.md" in s.value for s in at.subheader)
    finally:
        server.shutdown()


def test_versioned_migration_preserves_old_and_prevents_mixing(monkeypatch):
    uid = _uid("migrator")
    # Index initially with legacy 768-dim model name
    monkeypatch.setattr(core, "EMBED_MODEL", "nomic-embed-text")
    monkeypatch.setattr(
        ollama,
        "embed",
        lambda m, texts: [
            [0.5] * 1024 if "bge-m3" in m else [0.2] * 768
            for _ in texts
        ],
    )
    kinfo = kb.create_kb(uid, "Migration KB")
    kid = kinfo["id"]
    kb.index_document(uid, "doc.txt", b"TrustRAG supports hybrid vector and BM25 retrieval with citations.", kb_id=kid)
    old_cols = kb.list_kb_collections(uid, kid)
    assert len(old_cols) == 1 and "nomic_embed_text" in old_cols[0]["name"]

    # Switching EMBED_MODEL without migrating must raise instead of mixing dimensions/models
    monkeypatch.setattr(core, "EMBED_MODEL", "bge-m3")
    with pytest.raises(RuntimeError, match="Embedding model mismatch"):
        core.retrieve(uid, "hybrid retrieval", kb_id=kid)

    # Migrate into versioned bge-m3 collection, validating 1024-d and preserving old collection
    reports = kb.migrate_kb_embeddings(uid, kb_id=kid, target_model="bge-m3", delete_old=False)
    assert len(reports) == 1
    rep = reports[0]
    assert rep["validated"] is True
    assert rep["old_preserved"] is True
    assert rep["embed_dim"] == 1024
    assert rep["new_model"] == "bge-m3"
    assert "bge_m3_v2" in rep["new_collection"]

    cols_after = kb.list_kb_collections(uid, kid)
    names = {c["name"] for c in cols_after}
    assert rep["new_collection"] in names
    assert old_cols[0]["name"] in names

    # Retrieval works cleanly with top_k and reranker score reporting
    class FakeReranker:
        def rerank(self, query, docs):
            return [0.91 for _ in docs]

    monkeypatch.setattr(core, "_reranker", lambda: FakeReranker())
    hits, _ = core.retrieve(uid, "hybrid retrieval", top=1, kb_id=kid, use_rerank=True)
    assert len(hits) == 1 and hits[0]["rerank_score"] == 0.91

    hits_no_rr, _ = core.retrieve(uid, "hybrid retrieval", top=1, kb_id=kid, use_rerank=False)
    assert len(hits_no_rr) == 1 and "rerank_score" not in hits_no_rr[0]
