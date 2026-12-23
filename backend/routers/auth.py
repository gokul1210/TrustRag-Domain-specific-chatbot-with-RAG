"""Authentication, profile, settings, and admin RBAC router."""
import re, time
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
import core, kb
from backend import config, security

router = APIRouter(tags=["Auth"])
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.@-]{1,120}$")

class AuthCredentials(BaseModel):
    username: str = Field(..., min_length=1, max_length=120)
    password: str = Field(..., min_length=6, max_length=128)

    @field_validator("username")
    @classmethod
    def check_username(cls, v: str) -> str:
        clean = v.strip()
        if not USERNAME_RE.match(clean):
            raise ValueError("Username must be 1-120 chars using letters, digits, _, ., @, or -.")
        return clean

class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=120)
    password: str = Field(..., min_length=1, max_length=128)

class ProfileUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    email: str | None = Field(default=None, max_length=120)
    bio: str | None = Field(default=None, max_length=500)

    @field_validator("email")
    @classmethod
    def check_email(cls, v: str | None) -> str | None:
        if v is None or v.strip() == "":
            return "" if v is not None else None
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", v.strip()):
            raise ValueError("Invalid email address format.")
        return v.strip()

class PasswordChange(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)

class SettingsUpdate(BaseModel):
    theme: Literal["dark", "light"] | None = None
    default_model: str | None = Field(default=None, max_length=100)
    default_mode: Literal["Auto", "Documents", "General"] | None = None
    default_threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    default_temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    default_top_k: int | None = Field(default=None, ge=1, le=20)
    default_rerank: bool | None = None
    default_kb_id: int | None = Field(default=None, ge=1)
    default_eval_method: Literal["Vector", "BM25", "Hybrid", "Hybrid + rerank"] | None = None

class RoleUpdate(BaseModel):
    role: Literal["user", "admin"]

@router.post("/api/auth/register", status_code=status.HTTP_201_CREATED)
def register(body: AuthCredentials, request: Request, response: Response):
    if not core.register(body.username, body.password):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username is already taken.")
    uid = core.login(body.username, body.password)
    kb.ensure_default_kb(uid)
    user = core.get_user(uid)
    token = security.issue_token(user)
    security.set_session_cookie(response, token, request)
    config.logger.info("Registered user '%s' (id=%s, role=%s)", user["name"], user["id"], user["role"])
    return {"access_token": token, "token_type": "bearer", "user": user}

@router.post("/api/auth/login")
def login(body: LoginRequest, request: Request, response: Response):
    ip = security.client_ip(request)
    uname = body.username.strip()
    rl_keys = [f"user:{ip}:{uname.lower()}", f"ip:{ip}"]
    security.check_rate_limit(rl_keys)
    uid = core.login(uname, body.password)
    if not uid:
        security.record_failed_login(rl_keys)
        config.logger.warning("Failed login attempt for '%s' from %s", uname, ip)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password.")
    security.clear_failed_login(rl_keys)
    kb.ensure_default_kb(uid)
    user = core.get_user(uid)
    token = security.issue_token(user)
    security.set_session_cookie(response, token, request)
    return {"access_token": token, "token_type": "bearer", "user": user}

@router.post("/api/auth/logout")
def logout(request: Request, response: Response, user: dict = Depends(security.get_current_user)):
    jti = user.get("_token_jti")
    if jti:
        core.run("INSERT OR IGNORE INTO revoked_tokens(jti,exp) VALUES(?,?)", (jti, int(user["_token_exp"])))
        core.run("DELETE FROM revoked_tokens WHERE exp < ?", (int(time.time()),))
    security.clear_session_cookie(response, request)
    return {"ok": True}

@router.get("/api/auth/me")
def auth_me(user: dict = Depends(security.get_current_user)):
    return {k: v for k, v in user.items() if not k.startswith("_")}

@router.get("/api/profile")
@router.get("/api/auth/profile")
def get_profile(user: dict = Depends(security.get_current_user)):
    return {k: v for k, v in user.items() if not k.startswith("_")}

@router.patch("/api/profile")
@router.patch("/api/auth/profile")
def patch_profile(body: ProfileUpdate, user: dict = Depends(security.get_current_user)):
    return core.update_profile(user["id"], display_name=body.display_name, email=body.email, bio=body.bio)

@router.post("/api/profile/password")
@router.post("/api/auth/password")
def post_password(body: PasswordChange, user: dict = Depends(security.get_current_user)):
    try:
        core.change_password(user["id"], body.current_password, body.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {"ok": True}

@router.get("/api/settings")
@router.get("/api/auth/settings")
def get_settings(user: dict = Depends(security.get_current_user)):
    defaults = {
        "theme": "dark",
        "default_model": core.MODEL,
        "default_mode": "Auto",
        "default_threshold": 0.55,
        "default_temperature": 0.2,
        "default_top_k": core.DEFAULT_TOP_K,
        "default_rerank": core.DEFAULT_RERANK_ENABLED,
        "default_kb_id": kb.ensure_default_kb(user["id"]),
        "default_eval_method": "Hybrid + rerank",
    }
    return {**defaults, **user.get("settings", {})}

@router.put("/api/settings")
@router.put("/api/auth/settings")
def put_settings(body: SettingsUpdate, user: dict = Depends(security.get_current_user)):
    updates = body.model_dump(exclude_none=True)
    if "default_kb_id" in updates and not kb.get_kb(user["id"], updates["default_kb_id"]):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge base not found.")
    return core.update_settings(user["id"], updates)

@router.get("/api/admin/users")
@router.get("/api/auth/admin/users")
def api_admin_users(admin: dict = Depends(security.require_admin)):
    rows = core.run(
        """SELECT u.id, u.name, u.role, u.display_name, u.created_at, u.last_login_at,
                  (SELECT COUNT(*) FROM knowledge_bases k WHERE k.uid=u.id),
                  (SELECT COUNT(*) FROM documents d WHERE d.uid=u.id)
           FROM users u ORDER BY u.id"""
    )
    return {
        "items": [
            {
                "id": r[0], "username": r[1], "role": r[2], "display_name": r[3] or r[1],
                "created_at": r[4], "last_login_at": r[5], "kb_count": r[6], "doc_count": r[7],
            }
            for r in rows
        ]
    }

@router.patch("/api/admin/users/{target_uid}/role")
@router.patch("/api/auth/admin/users/{target_uid}/role")
def api_admin_set_role(target_uid: int, body: RoleUpdate, admin: dict = Depends(security.require_admin)):
    target = core.get_user(target_uid)
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if target_uid == admin["id"] and body.role != "admin":
        admin_cnt = core.run("SELECT COUNT(*) FROM users WHERE role='admin'")[0][0]
        if admin_cnt <= 1:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot demote the last admin.")
    core.run("UPDATE users SET role=? WHERE id=?", (body.role, target_uid))
    return {"id": target_uid, "username": target["name"], "role": body.role}
