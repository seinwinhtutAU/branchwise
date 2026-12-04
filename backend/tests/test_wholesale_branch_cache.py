from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from app.core.security import CurrentUser, get_current_app_user
from app.models.branch import Branch
from app.models.user import User, UserRole
from app.services import response_cache


def test_admin_wholesale_branch_lookup_uses_cache_and_rejects_unknown_branch(db_session, monkeypatch):
    response_cache.clear()
    wb = Branch(id="wb-cache-1", name="Wholesale Cache Branch", phone_number="091234567", address="Test Addr")
    ws_user = User(
        id="ws-cache-1",
        name="WS Staff",
        email="ws-cache@example.com",
        role=UserRole.WHOLESALE,
        branch_id="wb-cache-1",
    )
    admin = User(
        id="adm-cache-1",
        name="Admin",
        email="adm-cache@example.com",
        role=UserRole.ADMIN,
        branch_id=None,
        auth_user_id="auth-adm-cache-1",
    )
    db_session.add_all([wb, ws_user, admin])
    db_session.commit()

    # Simulate PostgreSQL dialect check on bind to exercise the cache path cleanly in SQLite tests
    bind = db_session.get_bind()
    monkeypatch.setattr(bind.dialect, "name", "postgresql")

    current = CurrentUser(id="auth-adm-cache-1", email="adm-cache@example.com")
    req = SimpleNamespace(
        query_params={"wholesale_branch_id": "wb-cache-1"},
        url=SimpleNamespace(path="/api/wholesale/suppliers"),
    )

    resolved = get_current_app_user(current=current, db=db_session, request=req)
    assert resolved.branch_id == "wb-cache-1"
    assert resolved.branch is not None
    assert resolved.branch.name == "Wholesale Cache Branch"

    # Unknown branch id must still raise 400
    bad_req = SimpleNamespace(
        query_params={"wholesale_branch_id": "does-not-exist"},
        url=SimpleNamespace(path="/api/wholesale/suppliers"),
    )
    with pytest.raises(HTTPException) as exc_info:
        get_current_app_user(current=current, db=db_session, request=bad_req)
    assert exc_info.value.status_code == 400

    response_cache.clear_prefix("wholesale_branches")
    response_cache.clear_prefix("app_user")
