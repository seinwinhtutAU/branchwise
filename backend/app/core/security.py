from dataclasses import dataclass
from functools import lru_cache
from urllib.parse import urlsplit

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from sqlalchemy.orm import Session, joinedload

from app.config import get_settings
from app.db.session import get_db
from app.models.branch import Branch
from app.models.user import User, UserRole
from app.services import response_cache

bearer_scheme = HTTPBearer(auto_error=False)

# Neon Auth (managed Better Auth) signs with EdDSA/Ed25519 and puts the auth instance's
# own base URL in both `iss` and `aud`. Supabase Auth, which issued these tokens until
# 2026-09-05, used ES256 with the audience "authenticated" — the shape of the check is
# the same, only the algorithm and the expected claims moved.
JWT_ALGORITHMS = ["EdDSA"]


def _jwks_url() -> str:
    settings = get_settings()
    if settings.neon_auth_jwks_url:
        return settings.neon_auth_jwks_url
    return f"{settings.neon_auth_base_url.rstrip('/')}/.well-known/jwks.json"


@lru_cache
def _get_jwk_client() -> PyJWKClient:
    # Cached because it holds the fetched key set: these tokens live 15 minutes, so a
    # fresh fetch per request would mean a network round trip on every single call.
    return PyJWKClient(_jwks_url())


def _origin_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


@dataclass
class CurrentUser:
    id: str
    email: str | None


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> CurrentUser:
    if credentials is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing bearer token")

    settings = get_settings()
    if not settings.neon_auth_base_url:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, "NEON_AUTH_BASE_URL is not configured"
        )

    # `iss` and `aud` are the auth host's ORIGIN — https://<host> — while the configured
    # base URL carries a path too (…/neondb/auth). Comparing against the full base URL
    # fails every token, which is exactly how this was found.
    issuer = _origin_of(settings.neon_auth_base_url)
    try:
        signing_key = _get_jwk_client().get_signing_key_from_jwt(credentials.credentials)
        payload = jwt.decode(
            credentials.credentials,
            signing_key.key,
            algorithms=JWT_ALGORITHMS,
            audience=issuer,
            issuer=issuer,
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token") from exc

    return CurrentUser(id=payload["sub"], email=payload.get("email"))


def get_current_app_user(
    current: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    request: Request = None,
) -> User:
    """The app-level profile behind the token — role, branch, name.

    Uses a 5-second micro-cache (cleared on user writes and test boundaries) so
    warm requests avoid an extra WAN query to `users` per HTTP call while preserving
    immediate consistency after role/branch updates.
    """
    def _load_snapshot() -> tuple:
        user = (
            db.query(User)
            .options(joinedload(User.branch))
            .filter(User.auth_user_id == current.id)
            .one_or_none()
        )
        if user is None:
            user = db.get(User, current.id, options=[joinedload(User.branch)])
        if user is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, "No user profile found for this account"
            )
        return (
            user.id,
            user.email,
            user.name,
            user.role,
            user.branch_id,
            user.auth_user_id,
            user.branch.name if user.branch else None,
        )

    bind = db.get_bind()
    if getattr(bind.dialect, "name", "") != "postgresql":
        user_id, email, name, role, branch_id, auth_user_id, branch_name = _load_snapshot()
    else:
        user_id, email, name, role, branch_id, auth_user_id, branch_name = response_cache.cached(
            ("app_user", current.id, id(bind)),
            _load_snapshot,
            ttl_seconds=5.0,
        )
    # The Wholesale renderer requests an explicit scope. Resolve it using the authenticated
    # profile without changing the stored account or the cached authentication snapshot.
    selected = request.query_params.get("wholesale_branch_id") if request is not None else None
    if selected is not None and request.url.path.startswith("/api/wholesale/") and branch_id is None:
        if role in (UserRole.ADMIN, UserRole.DEVELOPMENT):
            from app.services.branches import list_wholesale_branches

            if getattr(bind.dialect, "name", "") != "postgresql":
                branch = list_wholesale_branches(db).filter(Branch.id == selected).one_or_none()
                if branch is None:
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, "Select a wholesale branch.")
                branch_id, branch_name = branch.id, branch.name
            else:
                def _load_wholesale_branches() -> dict[str, str]:
                    return {b.id: b.name for b in list_wholesale_branches(db).all()}

                wholesale_branches = response_cache.cached(
                    ("wholesale_branches", id(bind)),
                    _load_wholesale_branches,
                    ttl_seconds=30.0,
                )
                resolved_name = wholesale_branches.get(selected)
                if resolved_name is None:
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, "Select a wholesale branch.")
                branch_id, branch_name = selected, resolved_name
    branch_obj = Branch(id=branch_id, name=branch_name) if branch_id and branch_name else None
    return User(
        id=user_id,
        email=email,
        name=name,
        role=role,
        branch_id=branch_id,
        auth_user_id=auth_user_id,
        branch=branch_obj,
    )
