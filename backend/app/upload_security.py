"""Uploaded files: what may be uploaded, and short-lived signed links for reading them back.

The browser shows photos with a plain <img src>, which cannot send a login header. So the API hands out
links like /uploads/<file>?exp=<unix>&sig=<hmac> that stop working after UPLOAD_URL_TTL_SECONDS and
cannot be forged without SECRET_KEY. The database keeps the plain /uploads/<file> path.
"""
import hashlib
import hmac
import re
import time
from typing import Optional, Tuple

from backend.app.config import SECRET_KEY, UPLOAD_URL_TTL_SECONDS

# Stored names look like batch_12_ab34cd56ef.jpg and nothing else is ever served.
STORED_NAME = re.compile(r"^batch_\d+_[0-9a-f]{10}\.(jpg|jpeg|png|webp)$")
_PATH_NAME = re.compile(r"^/uploads/([^/?#]+)")

MEDIA_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def detect_image_type(data: bytes) -> Optional[str]:
    """Return 'jpg', 'png' or 'webp' from the file's first bytes, or None for anything else
    (a renamed .html or .exe is rejected here, whatever its file name says)."""
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _sig(filename: str, exp: int) -> str:
    return hmac.new(SECRET_KEY.encode("utf-8"), f"{filename}|{exp}".encode("utf-8"), hashlib.sha256).hexdigest()


def sign_upload_url(path: Optional[str]) -> Optional[str]:
    """'/uploads/x.jpg' -> '/uploads/x.jpg?exp=..&sig=..'. Anything that is not one of our stored
    names is returned unchanged."""
    if not path:
        return path
    m = _PATH_NAME.match(path)
    if not m or not STORED_NAME.match(m.group(1)):
        return path
    exp = int(time.time()) + UPLOAD_URL_TTL_SECONDS
    return f"/uploads/{m.group(1)}?exp={exp}&sig={_sig(m.group(1), exp)}"


def verify_upload_signature(filename: str, exp: Optional[str], sig: Optional[str]) -> Tuple[bool, str]:
    """(ok, reason). Used by GET /uploads/{filename}."""
    if not STORED_NAME.match(filename or ""):
        return False, "bad name"
    try:
        exp_i = int(exp or "")
    except ValueError:
        return False, "missing signature"
    if not sig:
        return False, "missing signature"
    if exp_i < time.time():
        return False, "link expired"
    if not hmac.compare_digest(_sig(filename, exp_i), sig):
        return False, "bad signature"
    return True, ""
