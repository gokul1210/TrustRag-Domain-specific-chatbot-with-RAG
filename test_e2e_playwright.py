"""Real-model Playwright end-to-end test for Domain Specific Chatbot with RAG (TrustRAG).

Starts uvicorn (backend.main:app) against an isolated temporary SQLite/ChromaDB directory
and real local Ollama (llama3.2 / configured model + nomic-embed-text), then exercises:
1. User registration on /register (httpOnly cookie session).
2. Ollama connection status badge + dark/light theme toggle + mobile drawer layout.
3. Knowledge base PDF upload (docs/Paper_of_Trustrag.pdf) with background indexing completion.
4. Grounded question on /chat against the real Ollama model, verifying cited answer,
   citation side-panel passage inspection, and model-judged sentence evidence checks.
"""
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import expect, sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
PDF_PATH = os.path.join(ROOT, "docs", "Paper_of_Trustrag.pdf")
EDGE_EXE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_ready(url: str, proc: subprocess.Popen, log_path: str, timeout: float = 45.0) -> None:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        if proc.poll() is not None:
            with open(log_path, "r", encoding="utf-8", errors="replace") as lf:
                raise RuntimeError(f"uvicorn exited early ({proc.returncode}):\n{lf.read()}")
        try:
            with opener.open(url, timeout=5) as r:
                if r.status == 200:
                    return
        except Exception as exc:
            last_err = exc
            time.sleep(0.5)
    log_text = ""
    if os.path.isfile(log_path):
        with open(log_path, "r", encoding="utf-8", errors="replace") as lf:
            log_text = lf.read()
    raise TimeoutError(f"Server did not become ready at {url} ({last_err}). Logs:\n{log_text}")


def test_real_ollama_end_to_end():
    assert os.path.isfile(PDF_PATH), f"Sample PDF missing at {PDF_PATH}"
    tmp_dir = tempfile.mkdtemp(prefix="trustrag_e2e_")
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    log_path = os.path.join(tmp_dir, "uvicorn.log")
    env = os.environ.copy()
    env["TRUSTRAG_DB"] = os.path.join(tmp_dir, "e2e.db")
    env["TRUSTRAG_CHROMA_DIR"] = os.path.join(tmp_dir, "e2e_chroma")
    env["TRUSTRAG_JWT_SECRET"] = "e2e_playwright_secret_32_bytes_minimum"
    env["OLLAMA_TIMEOUT"] = "180"
    env["NO_PROXY"] = "127.0.0.1,localhost"
    env.setdefault("LLM_MODEL", "llama3.2")

    log_fp = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=ROOT,
        env=env,
        stdout=log_fp,
        stderr=subprocess.STDOUT,
    )
    try:
        _wait_ready(f"{base_url}/health", proc, log_path, timeout=45.0)
        _wait_ready(f"{base_url}/api/health", proc, log_path, timeout=15.0)
        with sync_playwright() as p:
            launch_kwargs = {"headless": True, "args": ["--no-proxy-server"]}
            if os.path.isfile(EDGE_EXE):
                launch_kwargs["executable_path"] = EDGE_EXE
            browser = p.chromium.launch(**launch_kwargs)
            context = browser.new_context(viewport={"width": 1280, "height": 860})
            page = context.new_page()

            # 1. Register user
            page.goto(f"{base_url}/register", wait_until="networkidle")
            page.get_by_placeholder("Letters, digits, _, ., -").fill("e2e_tester")
            page.get_by_label("Password (6+ characters)").fill("secret123")
            page.get_by_label("Confirm password").fill("secret123")
            page.get_by_role("button", name="Create Account").click()
            page.wait_for_url(f"{base_url}/chat", timeout=15000)

            # Verify live Ollama status badge and theme toggle
            badge = page.get_by_test_id("ollama-status-badge")
            expect(badge).to_be_visible(timeout=15000)
            expect(badge).to_contain_text("connected", ignore_case=True)
            html_el = page.locator("html")
            before_cls = html_el.get_attribute("class") or ""
            page.get_by_role("button", name="Toggle theme").click()
            after_cls = html_el.get_attribute("class") or ""
            assert ("dark" in before_cls) != ("dark" in after_cls), "Theme toggle did not switch dark class"
            page.get_by_role("button", name="Toggle theme").click()

            # Verify mobile menu layout
            page.set_viewport_size({"width": 390, "height": 844})
            menu_btn = page.get_by_role("button", name="Open menu")
            expect(menu_btn).to_be_visible()
            menu_btn.click()
            expect(page.get_by_role("link", name="Knowledge Base")).to_be_visible()
            page.get_by_role("link", name="Knowledge Base").click()
            page.wait_for_url(f"{base_url}/knowledge-base", timeout=10000)
            page.set_viewport_size({"width": 1280, "height": 860})

            # 2. Upload Paper_of_Trustrag.pdf & wait for indexing completion
            file_input = page.locator('input[type="file"][accept*=".pdf"]')
            file_input.set_input_files(PDF_PATH)
            expect(page.get_by_text("Paper_of_Trustrag.pdf").first).to_be_visible(timeout=15000)
            # Poll until table shows 'ready'
            expect(page.locator("td", has_text="ready").first).to_be_visible(timeout=120000)

            # 3. Navigate to Chat and ask question against real Ollama + uploaded PDF
            page.get_by_role("link", name="Chat", exact=True).click()
            page.wait_for_url(f"{base_url}/chat", timeout=10000)

            # Pick llama3.2 if installed, select Knowledge base mode, and ask question from Paper_of_Trustrag.pdf
            model_select = page.get_by_label("Chat model")
            expect(model_select).to_be_visible(timeout=10000)
            options = model_select.locator("option").all_text_contents()
            llama_opt = next((o for o in options if "llama3.2" in o), None)
            if llama_opt:
                model_select.select_option(llama_opt)

            page.get_by_role("button", name="Knowledge base", exact=True).click()
            composer = page.locator("textarea").first
            composer.fill("What is TrustRAG and what architecture or retrieval workflow does the paper describe?")
            page.get_by_role("button", name="Send").click()

            # Wait for citations and streaming completion
            citations_header = page.get_by_text("Citations (click any source to inspect passage)")
            expect(citations_header).to_be_visible(timeout=180000)
            expect(page.get_by_role("button", name="Stop")).to_be_hidden(timeout=180000)
            expect(page.locator("article span", has_text="Knowledge base").first).to_be_visible(timeout=15000)
            page.locator("button", has_text="Paper_of_Trustrag.pdf").first.click()
            side_panel = page.get_by_test_id("citation-side-panel")
            expect(side_panel).to_be_visible(timeout=10000)
            expect(side_panel).to_contain_text("Paper_of_Trustrag.pdf")

            # Verify model-judged evidence check renders
            evidence_summary = page.locator("summary", has_text="Evidence check:")
            expect(evidence_summary).to_be_visible(timeout=45000)
            evidence_summary.click()
            expect(page.get_by_text("Model judgement", exact=False).first).to_be_visible()

            context.close()
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
        log_fp.close()
        shutil.rmtree(tmp_dir, ignore_errors=True)
