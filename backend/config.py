"""Backend configuration, .env loading, environment validation, and logging setup."""
import logging, os
from dotenv import load_dotenv

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(BASE_DIR, ".env"))

ENV = (os.getenv("TRUSTRAG_ENV") or os.getenv("ENV") or "development").strip().lower()
IS_PROD = ENV in ("prod", "production")
DOCS_ENABLED = os.getenv("TRUSTRAG_DOCS_ENABLED", "true").strip().lower() in ("1", "true", "yes")

LOG_LEVEL = os.getenv("TRUSTRAG_LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("trustrag.api")

COOKIE_NAME = os.getenv("TRUSTRAG_COOKIE_NAME", "trustrag_session")
COOKIE_SECURE = os.getenv("TRUSTRAG_COOKIE_SECURE", "auto").strip().lower()
_raw_samesite = os.getenv("TRUSTRAG_COOKIE_SAMESITE", "lax").strip().lower()
COOKIE_SAMESITE = _raw_samesite if _raw_samesite in ("lax", "strict", "none") else "lax"
JWT_TTL_SECONDS = int(os.getenv("TRUSTRAG_JWT_TTL_SECONDS", "86400"))
MAX_UPLOAD_BYTES = int(os.getenv("TRUSTRAG_MAX_UPLOAD_MB", "25")) * 1024 * 1024
LOGIN_MAX_ATTEMPTS = int(os.getenv("TRUSTRAG_LOGIN_MAX_ATTEMPTS", "5"))
LOGIN_WINDOW_SEC = int(os.getenv("TRUSTRAG_LOGIN_WINDOW_SEC", "60"))
LOGIN_LOCKOUT_SEC = int(os.getenv("TRUSTRAG_LOGIN_LOCKOUT_SEC", "60"))
CORS_ORIGINS = [
    o.strip().rstrip("/")
    for o in os.getenv(
        "TRUSTRAG_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://localhost:8000,http://127.0.0.1:8000",
    ).split(",")
    if o.strip() and o.strip() != "*"
]
CORS_ORIGIN_REGEX = os.getenv("TRUSTRAG_CORS_ORIGIN_REGEX", "").strip() or None
