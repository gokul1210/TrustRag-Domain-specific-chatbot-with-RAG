"""Drives the real screens and Ollama client against a simulated Ollama server."""
import json, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from streamlit.testing.v1 import AppTest
import core, ollama

class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, *items):
        self.send_response(200)
        self.end_headers()
        self.wfile.write("\n".join(map(json.dumps, items)).encode())
    def do_GET(self):
        self.reply({"models": [{"name": "qwen2.5:7b"}, {"name": "nomic-embed-text:latest"}]})
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/api/embed":
            return self.reply({"embeddings": [[1.0, 0.5] for _ in body["input"]]})
        text = '{"support": [1]}' if body.get("format") else "Staff receive twelve leave days [1]."
        self.reply({"message": {"content": text}})

def test_screens(tmp_path, monkeypatch):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(ollama, "URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(core, "DB", str(tmp_path / "t.db"))
    monkeypatch.setattr(core, "_reranker", lambda: None)
    core.register("demo", "secret123")
    uid = core.login("demo", "secret123")
    core.add_document(uid, "leave.txt", b"Staff receive twelve leave days.")
    at = AppTest.from_file("app.py", default_timeout=30)
    at.session_state["uid"] = uid
    at.run()
    at.chat_input[0].set_value("How many leave days?").run()
    assert not at.exception and not at.error
    assert core.run("SELECT route FROM stats") == [("rag",)]
    [b for b in at.button if b.label == "Regenerate"][0].click().run()
    assert core.run("SELECT COUNT(*) FROM messages") == [(2,)]
    for page in ["Knowledge base", "Evaluation", "Analytics", "Models"]:
        at.radio[0].set_value(page).run()
        assert not at.exception, page
    server.shutdown()
