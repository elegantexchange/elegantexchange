"""Adding a consignor whose ID is already on file without a name or contact."""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from models import ConsignorCreate
from routes.consignors import check_consignor_id, fill_consignor


def _matches(doc, query):
    for key, want in query.items():
        have = doc.get(key)
        if isinstance(want, dict) and "$in" in want:
            if have not in want["$in"]:
                return False
        elif have != want:
            return False
    return True


class FakeCursor:
    def __init__(self, docs):
        self._docs = docs

    def __aiter__(self):
        self._it = iter(self._docs)
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class FakeCollection:
    def __init__(self, docs=None):
        self.docs = [dict(d) for d in docs or []]

    async def find_one(self, query, projection=None):
        for d in self.docs:
            if _matches(d, query):
                return dict(d)
        return None

    def find(self, query=None, projection=None):
        return FakeCursor([dict(d) for d in self.docs if _matches(d, query or {})])

    async def count_documents(self, query):
        return sum(1 for d in self.docs if _matches(d, query))

    async def update_one(self, query, update):
        for d in self.docs:
            if _matches(d, query):
                d.update(update.get("$set", {}))
                return


class FakeDb:
    def __init__(self, consignors, inventory=()):
        self.consignors = FakeCollection(consignors)
        self.inventory = FakeCollection(inventory)
        self.sales = FakeCollection()

    def __getitem__(self, name):
        return getattr(self, name)


def _req(db):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))


ADMIN = {"role": "admin", "email": "owner@example.com"}

PLACEHOLDER = {
    "consignor_id": "2047",
    "full_name": "(name needed) 2047",
    "phone": "",
    "phones": [],
    "email": "",
    "address": "",
    "payout_method": "Cash",
    "payout_details": "",
    "notes": "Dropped off 3 bags",
    "expiry_action": "donate",
    "date_of_drop_off": "",
    "import_flags": ["missing_name", "missing_contact", "missing_drop_off_date"],
    "needs_review": True,
}

JANE = {
    **PLACEHOLDER,
    "consignor_id": "2048",
    "full_name": "Jane Doe",
    "email": "jane@example.com",
    "import_flags": [],
    "needs_review": False,
}


def new_form(**overrides):
    base = dict(
        consignor_id="2047",
        full_name="Dana Reyes",
        phones=[{"type": "mobile", "number": "(617) 555-0142"}],
        phone="(617) 555-0142",
        email="Dana@Example.com",
        payout_method="Venmo",
        payout_details="@dana-r",
        expiry_action="pick-up",
        date_of_drop_off="2026-12-01",
        notes="Prefers texts",
    )
    base.update(overrides)
    return ConsignorCreate(**base)


def run(coro):
    return asyncio.run(coro)


def test_id_check_spots_an_incomplete_record():
    db = FakeDb(
        [PLACEHOLDER, JANE],
        inventory=[{"consignor_id": "2047", "status": "Active"}] * 3,
    )
    out = run(check_consignor_id("2047", _req(db), ADMIN))
    assert out["status"] == "incomplete"
    assert out["missing"] == ["name", "contact"]
    assert out["full_name"] == ""
    assert out["floor_items"] == 3
    assert out["next_id"] == "2049"


def test_id_check_names_who_has_a_complete_record():
    db = FakeDb([PLACEHOLDER, JANE])
    out = run(check_consignor_id("2048", _req(db), ADMIN))
    assert out["status"] == "taken"
    assert out["full_name"] == "Jane Doe"
    assert run(check_consignor_id("2050", _req(db), ADMIN))["status"] == "free"
    assert run(check_consignor_id("20", _req(db), ADMIN))["status"] == "invalid"


def test_named_record_without_contact_is_still_incomplete():
    db = FakeDb([{**JANE, "email": ""}])
    out = run(check_consignor_id("2048", _req(db), ADMIN))
    assert out["status"] == "incomplete"
    assert out["missing"] == ["contact"]
    assert out["full_name"] == "Jane Doe"


def test_fill_adds_the_form_to_the_blanks_only():
    db = FakeDb([PLACEHOLDER])
    out = run(fill_consignor("2047", new_form(), _req(db), ADMIN))
    saved = db.consignors.docs[0]
    assert saved["full_name"] == "Dana Reyes"
    assert saved["email"] == "dana@example.com"
    assert saved["phone"] == "(617) 555-0142"
    assert saved["payout_method"] == "Venmo"
    assert saved["payout_details"] == "@dana-r"
    assert saved["date_of_drop_off"] == "2026-12-01"
    # Already on file, so kept.
    assert saved["expiry_action"] == "donate"
    assert saved["notes"] == "Dropped off 3 bags\nPrefers texts"
    assert saved["import_flags"] == []
    assert saved["needs_review"] is False
    assert out["filled"] == [
        "name",
        "phone",
        "email",
        "payout",
        "drop-off date",
        "notes",
    ]


def test_fill_keeps_a_real_name_and_adds_a_new_phone():
    db = FakeDb([{**JANE, "email": ""}])
    run(
        fill_consignor(
            "2048",
            new_form(consignor_id="2048", full_name="Someone Else", email=""),
            _req(db),
            ADMIN,
        )
    )
    saved = db.consignors.docs[0]
    assert saved["full_name"] == "Jane Doe"
    assert saved["phone"] == "(617) 555-0142"


def test_fill_does_not_duplicate_a_phone_already_on_file():
    on_file = {
        **PLACEHOLDER,
        "phones": [{"type": "mobile", "number": "(617) 555-0142"}],
        "phone": "(617) 555-0142",
    }
    db = FakeDb([on_file])
    out = run(fill_consignor("2047", new_form(email=""), _req(db), ADMIN))
    assert len(db.consignors.docs[0]["phones"]) == 1
    assert "phone" not in out["filled"]


def test_fill_refuses_a_complete_record():
    db = FakeDb([JANE])
    with pytest.raises(HTTPException) as err:
        run(fill_consignor("2048", new_form(consignor_id="2048"), _req(db), ADMIN))
    assert err.value.status_code == 409
    assert "Jane Doe" in err.value.detail
    assert db.consignors.docs[0]["full_name"] == "Jane Doe"


def test_retail_staff_do_not_see_payout_fields_after_a_merge():
    db = FakeDb([PLACEHOLDER])
    out = run(fill_consignor("2047", new_form(), _req(db), {"role": "retail"}))
    assert "payout_details" not in out
    assert "total_owed" not in out
