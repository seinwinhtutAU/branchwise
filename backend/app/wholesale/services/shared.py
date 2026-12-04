"""Small figures used across more than one wholesale entity. Ports
frontend/renderer/.../wholesale/shared.ts's formatting-adjacent helpers that are actually
business rules rather than display."""


from fastapi import HTTPException, status


def share_pct(part: int, whole: int) -> int:
    """A part of a whole as a percentage, safe when the whole is nothing."""
    if whole <= 0:
        return 0
    return min(100, round((part / whole) * 100))


def assert_expected_version(entity, expected_version: int | None) -> None:
    """Rejects stale writes with 409 Conflict when the caller supplied a version_id."""
    if expected_version is None:
        return
    current = getattr(entity, "version_id", None)
    if current is not None and current != expected_version:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This record was updated by someone else. Please refresh to see the latest changes before saving.",
        )
