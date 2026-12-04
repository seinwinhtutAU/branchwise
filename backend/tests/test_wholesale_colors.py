"""Checks the server's colour grammar (app/wholesale/services/colors.py) against the
fixture shared with the front-end's copy of the same rules
(frontend/renderer/src/components/features/wholesale/shared.ts). Both copies must
produce the same messages and the same parse — see the fixture's own comment."""

import json
from pathlib import Path

import pytest

from app.wholesale.models.entities import WholesaleUnit
from app.wholesale.services.colors import color_qty_pairs, color_qty_problem, parse_color_qty

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "color_qty_cases.json").read_text())


@pytest.mark.parametrize("case", FIXTURE["problems"], ids=lambda case: repr(case["text"]))
def test_color_qty_problem_matches_the_shared_fixture(case: dict) -> None:
    assert color_qty_problem(case["text"]) == case["problem"]


@pytest.mark.parametrize("case", FIXTURE["parses"], ids=lambda case: repr(case["text"]))
def test_parse_color_qty_matches_the_shared_fixture(case: dict) -> None:
    entries = parse_color_qty(case["text"])
    assert [
        {"color": entry.color, "qty": entry.qty, "unit": entry.unit.value if entry.unit else None}
        for entry in entries
    ] == case["colors"]


@pytest.mark.parametrize("case", FIXTURE["parses"], ids=lambda case: repr(case["text"]))
def test_color_qty_pairs_matches_the_shared_fixture(case: dict) -> None:
    row_unit = WholesaleUnit(case["row_unit"])
    assert color_qty_pairs(case["text"], row_unit) == case["pairs"]


def test_a_colour_missing_its_unit_is_rejected() -> None:
    assert color_qty_problem("black10") == '"black10" needs a unit — s for sets, p for pairs, d for dozens.'


def test_an_unknown_letter_is_rejected() -> None:
    assert (
        color_qty_problem("black10x")
        == '"black10x" ends in "x" — use s for sets, p for pairs, d for dozens.'
    )


def test_mixed_units_on_one_line_are_summed_correctly() -> None:
    # black1s,black2p,pink1s — one set of black, two pairs of black, one set of pink.
    assert color_qty_pairs("black1s,black2p,pink1s", WholesaleUnit.SET) == 6 + 2 + 6


def test_color_validation_supports_myanmar_and_middle_digits() -> None:
    from fastapi import HTTPException
    from app.wholesale.services.colors import canonical_color_key, validate_color_name

    assert validate_color_name("Mix 2 Tone") == "Mix 2 Tone"
    assert validate_color_name("အနက်ရောင်") == "အနက်ရောင်"
    assert canonical_color_key("Grey") == "gray"
    with pytest.raises(HTTPException):
        validate_color_name("Black 2")


def test_wholesale_colors_api_crud_and_preset_guards(authed_client, db_session) -> None:
    from app.models.user import User, UserRole

    user = User(id="test-user-id", name="Color Tester", email="colors@example.com", role=UserRole.WHOLESALE)
    db_session.add(user)
    db_session.commit()

    listed = authed_client.get("/api/wholesale/colors")
    assert listed.status_code == 200
    names = {row["name"] for row in listed.json()}
    assert {"Black", "White", "Gray", "Mix"}.issubset(names)

    # Synonym collision (Grey maps to Gray preset)
    syn = authed_client.post("/api/wholesale/colors", json={"name": "Grey"})
    assert syn.status_code == 409

    # Trailing digit rejected
    bad = authed_client.post("/api/wholesale/colors", json={"name": "Blue 2"})
    assert bad.status_code == 422

    # Valid custom color CRUD
    created = authed_client.post("/api/wholesale/colors", json={"name": "Olive Green"})
    assert created.status_code == 201
    cid = created.json()["color_id"]

    updated = authed_client.patch(
        f"/api/wholesale/colors/{cid}",
        json={"name": "Moss Green", "expected_version": 1},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Moss Green"

    # Preset color cannot be hard-deleted
    gray_id = next(row["color_id"] for row in listed.json() if row["name"] == "Gray")
    assert authed_client.delete(f"/api/wholesale/colors/{gray_id}").status_code == 400

    # Unused custom color can be hard-deleted
    assert authed_client.delete(f"/api/wholesale/colors/{cid}").status_code == 204
