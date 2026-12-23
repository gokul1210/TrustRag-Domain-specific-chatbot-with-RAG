"""Minimal Ollama HTTP client supporting local and secured remote Ollama servers."""
import json, os, urllib.error, urllib.parse, urllib.request

URL = os.getenv("OLLAMA_URL", "http://localhost:11434")
_LAST_ERROR: str | None = None


def _base_url() -> str:
    return (URL or os.getenv("OLLAMA_URL", "http://localhost:11434")).strip().rstrip("/")


def is_local_url(url: str | None = None) -> bool:
    parsed = urllib.parse.urlparse((url or _base_url()).lower())
    host = (parsed.hostname or "").strip("[]")
    return host in ("", "localhost", "127.0.0.1", "0.0.0.0", "::1")


def _safe_target(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or "unknown"
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme or 'http'}://{host}{port}"


def _auth_headers(extra: dict | None = None) -> dict[str, str]:
    headers = dict(extra or {})
    api_key = (os.getenv("OLLAMA_API_KEY") or os.getenv("OLLAMA_BEARER_TOKEN") or "").strip()
    if api_key and "Authorization" not in headers:
        headers["Authorization"] = f"Bearer {api_key}"
    cf_id = os.getenv("OLLAMA_CF_ACCESS_CLIENT_ID", "").strip()
    cf_secret = os.getenv("OLLAMA_CF_ACCESS_CLIENT_SECRET", "").strip()
    if cf_id and cf_secret:
        headers["CF-Access-Client-Id"] = cf_id
        headers["CF-Access-Client-Secret"] = cf_secret
    return headers


def _open(path, body=None, timeout=None):
    global _LAST_ERROR
    if timeout is None:
        timeout = float(os.getenv("OLLAMA_TIMEOUT", "300"))
    data = json.dumps(body).encode() if body is not None else None
    base_headers = {"Content-Type": "application/json"} if body is not None else {}
    target = _base_url()
    req = urllib.request.Request(target + path, data, _auth_headers(base_headers))
    try:
        res = urllib.request.urlopen(req, timeout=timeout)
        _LAST_ERROR = None
        return res
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        detail = raw
        try:
            detail = json.loads(raw).get("error", raw)
        except ValueError:
            pass
        msg = f"Ollama HTTP {e.code}: {detail or e.reason}"
        _LAST_ERROR = msg
        raise RuntimeError(msg) from e
    except urllib.error.URLError as e:
        msg = f"Ollama is unreachable at {_safe_target(target)}: {e.reason}"
        _LAST_ERROR = msg
        raise ConnectionError(msg) from e


def models():
    """Installed model names, or None if Ollama is unreachable."""
    global _LAST_ERROR
    try:
        with _open("/api/tags", timeout=float(os.getenv("OLLAMA_TAGS_TIMEOUT", "5"))) as r:
            return [m["name"] for m in json.load(r).get("models", [])]
    except (OSError, RuntimeError, ValueError) as exc:
        _LAST_ERROR = str(exc)
        return None


def last_error() -> str | None:
    return _LAST_ERROR


def embed(model, texts):
    if not texts:
        return []
    with _open("/api/embed", {"model": model, "input": texts}) as r:
        return json.load(r)["embeddings"]


def chat(model, messages, temperature=0.2, fmt=None):
    """Yield response text as it is generated."""
    opts = {"temperature": temperature, "num_ctx": 8192, "num_predict": 512 if fmt else 2048}
    body = {"model": model, "messages": messages, "stream": True, "options": opts}
    if fmt:
        body["format"] = fmt
    default_timeout = 60 if fmt else float(os.getenv("OLLAMA_TIMEOUT", "300"))
    with _open("/api/chat", body, timeout=default_timeout) as r:
        for line in r:
            if not line.strip():
                continue
            part = json.loads(line)
            if "error" in part:
                raise RuntimeError(part["error"])
            chunk = part.get("message", {}).get("content", "")
            if chunk:
                yield chunk
