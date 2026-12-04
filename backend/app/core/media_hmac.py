"""HMAC-signed proxy URLs for Grocery and Wholesale media endpoints."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from app.config import get_settings

MEDIA_PREFIXES = (
    "/api/grocery/images/",
    "/api/wholesale/products/images/",
    "/api/wholesale/images/receipts/",
)

# Quantize expiration into 1-hour buckets so URLs remain stable for browser
# caching while staying valid for 1-2 hours from issuance.
DEFAULT_MEDIA_WINDOW_SECONDS = 3600

_EPHEMERAL_SECRET = secrets.token_bytes(32)


def _get_signing_key() -> bytes:
    settings = get_settings()
    if settings.media_hmac_secret:
        return settings.media_hmac_secret.encode("utf-8")
    if settings.r2_secret_access_key:
        return hmac.new(
            settings.r2_secret_access_key.encode("utf-8"),
            b"branchwise-media-hmac",
            hashlib.sha256,
        ).digest()
    return _EPHEMERAL_SECRET


def is_media_path(value: str) -> bool:
    return value.startswith(MEDIA_PREFIXES)


def strip_media_signature(url: str) -> str:
    """Remove transient exp/sig query params from a media proxy URL."""
    if not isinstance(url, str) or not is_media_path(url):
        return url
    parts = urlsplit(url)
    filtered_query = [
        (k, v)
        for k, v in parse_qsl(parts.query, keep_blank_values=True)
        if k not in ("exp", "sig")
    ]
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(filtered_query), parts.fragment)
    )


def _compute_signature(clean_path: str, exp: int) -> str:
    payload = f"{clean_path}:{exp}".encode("utf-8")
    return hmac.new(_get_signing_key(), payload, hashlib.sha256).hexdigest()


def sign_media_path(path: str, window_seconds: int = DEFAULT_MEDIA_WINDOW_SECONDS) -> str:
    """Attach short-lived HMAC `exp` and `sig` query parameters to a media path."""
    clean_path = strip_media_signature(path)
    now = int(time.time())
    exp = ((now // window_seconds) + 2) * window_seconds
    sig = _compute_signature(clean_path, exp)
    sep = "&" if "?" in clean_path else "?"
    return f"{clean_path}{sep}exp={exp}&sig={sig}"


def verify_media_signature(path: str, exp: int | None, sig: str | None) -> bool:
    """Verify that `sig` is a valid, unexpired HMAC signature for `path`."""
    if exp is None or not sig:
        return False
    if exp < int(time.time()):
        return False
    expected = _compute_signature(path, exp)
    return hmac.compare_digest(expected, sig)


def sign_media_url(value: str | None) -> str | None:
    """Attach HMAC parameters when `value` is a relative Grocery/Wholesale media URL."""
    if isinstance(value, str) and is_media_path(value):
        return sign_media_path(value)
    return value


def sign_media_url_list(
    primary: str | None, urls: list | None
) -> tuple[str | None, list[str]]:
    """Normalize and attach HMAC signatures to an image URL pair `(primary, list)`."""
    resolved: list[str] = []
    if urls and isinstance(urls, list):
        for item in urls:
            if isinstance(item, str) and item.strip():
                clean = item.strip()
                if clean not in resolved:
                    resolved.append(clean)
    if not resolved and isinstance(primary, str) and primary.strip():
        resolved.append(primary.strip())
    signed_urls = [sign_media_url(url) or url for url in resolved]
    signed_primary = signed_urls[0] if signed_urls else sign_media_url(primary)
    return signed_primary, signed_urls


def sign_media_urls_in_payload(payload: Any) -> Any:
    """Recursively sign any relative Grocery/Wholesale media URLs in a JSON payload."""
    if isinstance(payload, str):
        return sign_media_path(payload) if is_media_path(payload) else payload
    if isinstance(payload, list):
        return [sign_media_urls_in_payload(item) for item in payload]
    if isinstance(payload, dict):
        return {k: sign_media_urls_in_payload(v) for k, v in payload.items()}
    return payload
