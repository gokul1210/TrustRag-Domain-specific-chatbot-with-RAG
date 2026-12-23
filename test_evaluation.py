"""Tests for Stage 2 evaluation: multi-passage Recall@K, citation support, local judge & RAGAS integration."""
import json
import pytest
import core, evaluation, ollama

@pytest.fixture(autouse=True)
def setup(tmp_path, monkeypatch):
    monkeypatch.setattr(core, "DB", str(tmp_path / "eval.db"))
    core._INITIALIZED_DBS.clear()
    monkeypatch.setattr(core, "_reranker", lambda: None)
    monkeypatch.setattr(
        ollama,
        "embed",
        lambda m, texts: [
            [t.lower().count("leave") + t.lower().count("vacation") + 0.1,
             t.lower().count("rrf") + t.lower().count("fusion") + 0.1,
             t.lower().count("ocr") + t.lower().count("scan") + 0.1]
            for t in texts
        ],
    )

def _uid(name="u1"):
    core.register(name, "secret123")
    return core.login(name, "secret123")

def test_multi_passage_recall_at_k():
    uid = _uid()
    core.add_document(uid, "a.txt", b"leave policy allows 12 annual leave days")
    core.add_document(uid, "b.txt", b"vacation carry over and leave approval rules")
    core.add_document(uid, "c.txt", b"cafeteria lunch menu and parking spots")
    tests = [
        {"question": "leave rules", "relevant_passages": "a.txt; b.txt"},
        {"question": "leave policy", "doc": "a.txt;c.txt", "page": ""},
    ]
    res = core.evaluate(uid, tests, method="Hybrid", k=2)
    assert res["recall_at_k"] == 0.75  # 1.0 on row 1 (a & b), 0.5 on row 2 (only a in top-2)
    assert res["hit_rate"] == 1.0
    assert res["context_precision_ir"] == 1.0

def test_multi_page_parsing_and_citation_support(monkeypatch):
    rows = [
        {"question": "Q1", "doc": "paper.pdf", "page": "3;4", "reference": "Ref answer"},
        {"question": "Q2", "relevant_passages": '[{"doc": "paper.pdf", "page": 5}]'},
    ]
    cases = evaluation.parse_test_cases(rows)
    assert [(t.doc, t.page) for t in cases[0].targets] == [("paper.pdf", 3), ("paper.pdf", 4)]
    assert [(t.doc, t.page) for t in cases[1].targets] == [("paper.pdf", 5)]

    monkeypatch.setattr(ollama, "chat", lambda *a: iter(['{"support": [1, 0]}']))
    cit = evaluation.citation_metrics(
        "Employees get 12 leave days [1]. The moon is made of green cheese [9].",
        [{"text": "Employees get 12 leave days."}],
    )
    assert cit["citation_format_rate"] == 0.5
    assert cit["citation_support_rate"] == 0.5

def test_full_rag_evaluation_local_fallback(monkeypatch):
    uid = _uid()
    core.add_document(uid, "policy.txt", b"Annual leave is 12 days per year. Unused leave expires.")

    def fake_chat(model, messages, temp=0.0, fmt=None):
        prompt = messages[-1]["content"]
        if fmt == "json" and "PASSAGES" in prompt:
            return iter(['{"support": [1]}'])
        if fmt == "json" and "faithfulness" in prompt:
            return iter(['{"faithfulness": 0.9, "context_precision": 1.0, "context_recall": 0.85}'])
        return iter(["Employees receive 12 annual leave days [1]."])

    monkeypatch.setattr(ollama, "chat", fake_chat)
    res = core.evaluate_rag(
        uid,
        [{"question": "How many leave days?", "doc": "policy.txt", "reference": "12 annual leave days"}],
        method="Vector",
        k=2,
        chat_model="qwen2.5:0.5b",
        use_ragas=False,
    )
    assert res["recall_at_k"] == 1.0
    assert res["faithfulness"] == 0.9
    assert res["context_precision"] == 1.0
    assert res["context_recall"] == 0.85
    assert res["citation_support_rate"] == 1.0
    assert res["answer_relevance"] is not None
    assert len(res["details"]) == 1

def test_ragas_adapter_error_falls_back_cleanly(monkeypatch):
    uid = _uid()
    core.add_document(uid, "policy.txt", b"Annual leave is 12 days per year.")

    async def boom(*a, **kw):
        return [{"faithfulness": None, "answer_relevance": None, "context_precision": None, "context_recall": None}], "test error"

    monkeypatch.setattr(evaluation, "_score_with_ragas_async", boom)
    monkeypatch.setattr(
        ollama,
        "chat",
        lambda m, msgs, t=0.0, fmt=None: iter(
            ['{"support": [1]}'] if (fmt == "json" and "PASSAGES" in msgs[-1]["content"])
            else (['{"faithfulness": 0.8, "context_precision": 0.9, "context_recall": 1.0}'] if fmt == "json"
                  else ["Annual leave is 12 days [1]."])
        ),
    )
    res = core.evaluate_rag(
        uid,
        [{"question": "How many leave days?", "doc": "policy.txt", "reference": "12 days"}],
        method="Vector",
        k=1,
        use_ragas=True,
    )
    assert res["ragas_error"] == "test error"
    assert res["faithfulness"] == 0.8
    assert res["context_recall"] == 1.0

def test_evaluation_ui_renders_stage2_results(tmp_path, monkeypatch):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import threading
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
            self.reply({"message": {"content": "Answer [1]."}})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        monkeypatch.setattr(ollama, "URL", f"http://127.0.0.1:{server.server_port}")
        monkeypatch.setattr(core, "DB", str(tmp_path / "ui_eval.db"))
        core._INITIALIZED_DBS.clear()
        core.register("u", "secret123")
        uid = core.login("u", "secret123")
        core.run("INSERT INTO evals(uid,result) VALUES(?,?)", (uid, json.dumps({
            "method": "Hybrid + rerank", "model": "qwen2.5:0.5b", "questions": 1, "k": 4,
            "evaluator": "ragas+local", "recall_at_k": 1.0, "hit_rate": 1.0, "precision": 0.5,
            "mrr": 1.0, "context_precision": 1.0, "context_recall": 1.0,
            "faithfulness": 0.9, "answer_relevance": 0.95, "citation_support_rate": 1.0,
            "latency_s": 1.2, "details": [{"question": "Q1", "recall_at_k": 1.0}],
        })))
        at = AppTest.from_file("app.py", default_timeout=30)
        at.session_state["uid"] = uid
        at.run()
        at.radio[0].set_value("Evaluation").run()
        assert not at.exception and not at.error
        labels = [m.label for m in at.metric]
        assert "Recall@K" in labels and "Faithfulness" in labels and "Citation Supp." in labels
    finally:
        server.shutdown()
