"""Shared access guard for retail endpoints."""

from pathlib import Path
import re
from urllib.parse import quote

from fastapi import Depends, HTTPException, status

from app.core.security import get_current_app_user
from app.models.user import User, UserRole


def require_retail(user: User = Depends(get_current_app_user)) -> None:
    """Allow retail access, including admins' read-only dashboard and health views."""
    if user.role not in (
        UserRole.DEVELOPMENT,
        UserRole.ADMIN,
        UserRole.RETAIL_MANAGEMENT,
        UserRole.RETAIL,
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot use the retail workspace")


def require_retail_operations(user: User = Depends(get_current_app_user)) -> None:
    """Allow every retail operational role; wholesale remains isolated."""
    if user.role not in (
        UserRole.DEVELOPMENT,
        UserRole.ADMIN,
        UserRole.RETAIL_MANAGEMENT,
        UserRole.RETAIL,
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot use retail operations")


def require_assistant_access(user: User = Depends(get_current_app_user)) -> None:
    """Restrict the assistant to roles trusted with cross-branch analysis and guidance."""
    if user.role not in (UserRole.DEVELOPMENT, UserRole.ADMIN):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot use the assistant")


def require_advanced_dashboard(user: User = Depends(get_current_app_user)) -> None:
    """Allow the four high-information dashboard tabs for every retail role except wholesale."""
    if user.role not in (
        UserRole.DEVELOPMENT,
        UserRole.ADMIN,
        UserRole.RETAIL_MANAGEMENT,
        UserRole.RETAIL,
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot use this dashboard view")


def require_retail_management(user: User = Depends(get_current_app_user)) -> None:
    """Restricts an action to the roles trusted to decide a missing import day was a
    genuine branch closure rather than a forgotten upload — plain retail/wholesale
    accounts can see the gap but not sign off on it."""
    if user.role not in (UserRole.DEVELOPMENT, UserRole.ADMIN, UserRole.RETAIL_MANAGEMENT):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot mark a day as closed")


def require_grocery(user: User = Depends(get_current_app_user)) -> User:
    """Allow grocery POS/store users, admins, and development accounts."""
    if user.role not in (
        UserRole.GROCERY_USER,
        UserRole.GROCERY,
        UserRole.ADMIN,
        UserRole.DEVELOPMENT,
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot use the grocery workspace")
    return user


def require_grocery_branch(branch_id: str, user: User) -> str:
    """Enforce branch isolation when a grocery user is scoped to a specific branch."""
    if (
        user.role not in (UserRole.ADMIN, UserRole.DEVELOPMENT)
        and user.branch_id
        and user.branch_id != branch_id
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "This account cannot access another branch's grocery data",
        )
    return branch_id


def safe_content_disposition(filename: str, fallback: str = "download") -> str:
    """Build an attachment Content-Disposition header safe against header injection."""
    base = Path(filename or fallback).name
    cleaned = re.sub(r'[\x00-\x1f\x7f"\\;]', "_", base).strip() or fallback
    ascii_fallback = cleaned.encode("ascii", "ignore").decode("ascii").strip() or fallback
    if ascii_fallback == cleaned:
        return f'attachment; filename="{ascii_fallback}"'
    encoded = quote(cleaned, safe="")
    return f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"
