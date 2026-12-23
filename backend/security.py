"""Security utilities: JWT/httpOnly cookie sessions, rate limiting, RBAC, Ollama generation state."""
import os, secrets, threading, time, uuid
from fastapi import Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
import core
from backend import config

security = HTTPBearer(auto_error=False)

_GEN_LOCK = threading.Lock()
_ACTIVE_GENERATIONS = 0
_STOP_EVENTS: dict[str, threading.Event] = {}

def begin_generation() -> None:
    global _ACTIVE_GENERATIONS
    with _GEN_LOCK:
        _ACTIVE_GENERATIONS += 1

def end_generation() -> None:
    global _ACTIVE_GENERATIONS
    with _GEN_LOCK:
        _ACTIVE_GENERATIONS = max(0, _ACTIVE_GENERATIONS - 1)

def active_generations() -> int:
    with _GEN_LOCK:
        return _ACTIVE_GENERATIONS

def register_stream(stream_id: str) -> threading.Event:
    ev = threading.Event()
    with _GEN_LOCK:
        _STOP_EVENTS[stream_id] = ev
    return ev

def stop_stream(stream_id: str) -> bool:
    with _GEN_LOCK:
        ev = _STOP_EVENTS.get(stream_id)
        if ev:
            ev.set()
            return True
    return False

def unregister_stream(stream_id: str) -> None:
    with _GEN_LOCK:
        _STOP_EVENTS.pop(stream_id, None)

def jwt_secret() -> str:
    env_sec = os.getenv("TRUSTRAG_JWT_SECRET", "").strip()
    if env_sec:
        return env_sec
    rows = core.run("SELECT value FROM app_config WHERE key='jwt_secret'")
    if rows:
        return rows[0][0]
    secret = secrets.token_urlsafe(48)
    core.run("INSERT OR IGNORE INTO app_config(key,value) VALUES('jwt_secret',?)", (secret,))
    config.logger.warning("TRUSTRAG_JWT_SECRET not set in .env; using persistent generated secret in SQLite app_config.")
    return core.run("SELECT value FROM app_config WHERE key='jwt_secret'")[0][0]

def issue_token(user: dict) -> str:
    now = int(time.time())
    payload = {
        "sub": str(user["id"]),
        "name": user["name"],
        "role": user["role"],
        "jti": uuid.uuid4().hex,
        "iat": now,
        "exp": now + config.JWT_TTL_SECONDS,
    }
    return jwt.encode(payload, jwt_secret(), algorithm="HS256")

def _cookie_secure(request: Request | None) -> bool:
    if config.COOKIE_SAMESITE == "none":
        return True
    if config.COOKIE_SECURE in ("1", "true", "yes"):
        return True
    if config.COOKIE_SECURE in ("0", "false", "no"):
        return False
    if request is not None:
        fwd_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
        if fwd_proto == "https" or request.url.scheme == "https":
            return True
    return False

def set_session_cookie(response: Response, token: str, request: Request | None = None) -> None:
    response.set_cookie(
        key=config.COOKIE_NAME,
        value=token,
        httponly=True,
        samesite=config.COOKIE_SAMESITE,
        secure=_cookie_secure(request),
        max_age=config.JWT_TTL_SECONDS,
        path="/",
    )

def clear_session_cookie(response: Response, request: Request | None = None) -> None:
    response.delete_cookie(
        key=config.COOKIE_NAME,
        path="/",
        samesite=config.COOKIE_SAMESITE,
        secure=_cookie_secure(request),
        httponly=True,
    )

def decode_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, jwt_secret(), algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired session token.") from exc
    jti = payload.get("jti")
    if jti and core.run("SELECT 1 FROM revoked_tokens WHERE jti=?", (jti,)):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session has been logged out.")
    return payload

def get_current_user(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(security),
) -> dict:
    token = creds.credentials if (creds and creds.credentials) else request.cookies.get(config.COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    payload = decode_token(token)
    try:
        uid = int(payload["sub"])
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject.") from exc
    user = core.get_user(uid)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found.")
    user["_token_jti"] = payload.get("jti")
    user["_token_exp"] = payload.get("exp", int(time.time()) + config.JWT_TTL_SECONDS)
    return user

def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin role required.")
    return user

def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "local"

def check_rate_limit(keys: list[str]) -> None:
    now = time.time()
    for key in keys:
        rows = core.run("SELECT count,window_start,locked_until FROM login_attempts WHERE key=?", (key,))
        if not rows:
            continue
        _, win_start, locked_until = rows[0]
        if locked_until and locked_until > now:
            retry = max(1, int(locked_until - now))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many failed login attempts. Retry in {retry}s.",
                headers={"Retry-After": str(retry)},
            )
        if now - win_start > config.LOGIN_WINDOW_SEC:
            core.run("DELETE FROM login_attempts WHERE key=?", (key,))

def record_failed_login(keys: list[str]) -> None:
    now = time.time()
    for key, mult in zip(keys, (1, 3)):
        limit = config.LOGIN_MAX_ATTEMPTS * mult
        rows = core.run("SELECT count,window_start FROM login_attempts WHERE key=?", (key,))
        if not rows or (now - rows[0][1] > config.LOGIN_WINDOW_SEC):
            core.run(
                "INSERT INTO login_attempts(key,count,window_start,locked_until) VALUES(?,?,?,0) "
                "ON CONFLICT(key) DO UPDATE SET count=1, window_start=excluded.window_start, locked_until=0",
                (key, 1, now),
            )
        else:
            new_cnt = rows[0][0] + 1
            locked = now + config.LOGIN_LOCKOUT_SEC if new_cnt >= limit else 0.0
            core.run("UPDATE login_attempts SET count=?, locked_until=? WHERE key=?", (new_cnt, locked, key))

def clear_failed_login(keys: list[str]) -> None:
    for key in keys:
        core.run("DELETE FROM login_attempts WHERE key=?", (key,))
