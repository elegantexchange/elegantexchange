"""Appointments: form validation, shop-time math and the Google Calendar event."""
from datetime import datetime, timezone

import pytest

import google_calendar as gc
import asyncio

from fastapi import HTTPException

from routes.appointments import (
    AppointmentIn,
    _check_consignor,
    appointment_times,
    format_phone,
    validate,
)

NOW = datetime(2026, 11, 27, 15, 0, tzinfo=timezone.utc)  # 10:00 AM in New York


def form(**overrides):
    base = dict(
        client_name="  Dana   Reyes ",
        phone="617.555.0142",
        purpose="consultation",
        date="2026-12-02",
        time="14:30",
        duration_min=30,
        notes="Bringing winter coats",
    )
    base.update(overrides)
    return AppointmentIn(**base)


def test_valid_form_is_cleaned_into_shop_time():
    out = validate(form(), now=NOW)
    assert out["client_name"] == "Dana Reyes"
    assert out["phone"] == "(617) 555-0142"
    assert out["purpose_label"] == "New consignor consultation"
    assert out["starts_at"] == "2026-12-02T14:30:00-05:00"
    assert out["ends_at"] == "2026-12-02T15:00:00-05:00"
    assert out["starts_utc"] == "2026-12-02T19:30:00+00:00"


def test_daylight_saving_offsets_follow_the_date():
    start, _ = appointment_times("2027-06-15", "10:00", 60)
    assert start.isoformat() == "2027-06-15T10:00:00-04:00"


@pytest.mark.parametrize(
    "overrides, message",
    [
        ({"client_name": "  "}, "name"),
        ({"phone": "555-0142"}, "phone"),
        ({"purpose": "other", "purpose_other": " "}, "purpose"),
        ({"date": "12/02/2026"}, "date"),
        ({"time": "25:00"}, "time"),
        ({"duration_min": 20}, "Length"),
        ({"date": "2026-11-26"}, "passed"),
    ],
)
def test_bad_forms_explain_what_to_fix(overrides, message):
    with pytest.raises(ValueError, match=message):
        validate(form(**overrides), now=NOW)


def test_other_purpose_uses_the_teams_words():
    out = validate(form(purpose="other", purpose_other="Bridal fitting"), now=NOW)
    assert out["purpose_label"] == "Bridal fitting"
    assert validate(form(purpose_other="ignored"), now=NOW)["purpose_other"] == ""


def test_phone_formatting_keeps_odd_numbers_as_typed():
    assert format_phone("1 (617) 555 0142") == "(617) 555-0142"
    assert format_phone("+44 20 7946 0958") == "+44 20 7946 0958"


def test_event_invites_the_owner_on_shop_time():
    appt = {"id": "a1", "booked_by": "Johan", **validate(form(), now=NOW)}
    body = gc.event_body(appt, owner_email="Owner@Example.com", account_email="shop@example.com")
    assert body["summary"] == "New consignor consultation · Dana Reyes"
    assert body["start"] == {"dateTime": "2026-12-02T14:30:00", "timeZone": "America/New_York"}
    assert body["end"]["dateTime"] == "2026-12-02T15:00:00"
    assert body["attendees"] == [{"email": "owner@example.com"}]
    assert "(617) 555-0142" in body["description"]
    assert "Bringing winter coats" in body["description"]


def test_owner_is_not_invited_to_their_own_calendar():
    appt = {"id": "a1", **validate(form(), now=NOW)}
    body = gc.event_body(appt, owner_email="shop@example.com", account_email="SHOP@example.com")
    assert body["attendees"] == []


class FakeCollection:
    def __init__(self, doc):
        self.doc = doc

    async def find_one(self, _q):
        return dict(self.doc)

    async def update_one(self, _q, update, upsert=False):
        self.doc.update(update.get("$set", {}))


class FakeDb:
    def __init__(self, conn):
        self.google_calendar = FakeCollection(conn)


def run_with_google(monkeypatch, handler, conn):
    """Point the module's httpx client at a fake Google that answers with `handler`."""
    import asyncio

    import httpx

    calls = []

    def record(request):
        calls.append(request)
        return handler(request)

    real = httpx.AsyncClient

    class FakeClient(real):
        def __init__(self, *a, **kw):
            kw["transport"] = httpx.MockTransport(record)
            super().__init__(*a, **kw)

    monkeypatch.setattr(gc.httpx, "AsyncClient", FakeClient)
    for key in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"):
        monkeypatch.setenv(key, "test")
    db = FakeDb(conn)
    return db, calls, asyncio.run


CONNECTED = {
    "refresh_token": "r1",
    "access_token": "old",
    "expires_at": "2000-01-01T00:00:00+00:00",  # expired, forces a refresh
    "account_email": "shop@example.com",
    "owner_email": "owner@example.com",
}


def test_push_refreshes_the_token_then_creates_the_event(monkeypatch):
    import httpx

    def google(request):
        if request.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "new", "expires_in": 3600})
        assert request.headers["Authorization"] == "Bearer new"
        assert request.url.params["sendUpdates"] == "all"
        return httpx.Response(200, json={"id": "evt1"})

    db, calls, run = run_with_google(monkeypatch, google, dict(CONNECTED))
    appt = {"id": "a1", **validate(form(), now=NOW)}
    assert run(gc.push_event(db, appt)) == "evt1"
    assert [c.method for c in calls] == ["POST", "POST"]
    assert db.google_calendar.doc["access_token"] == "new"


def test_reschedule_patches_and_recreates_a_deleted_event(monkeypatch):
    import httpx

    def google(request):
        if request.method == "PATCH":
            return httpx.Response(404)
        return httpx.Response(200, json={"id": "evt2"})

    conn = {**CONNECTED, "access_token": "live", "expires_at": "2999-01-01T00:00:00+00:00"}
    db, calls, run = run_with_google(monkeypatch, google, conn)
    appt = {"id": "a1", "google_event_id": "gone", **validate(form(), now=NOW)}
    assert run(gc.push_event(db, appt)) == "evt2"
    assert [c.method for c in calls] == ["PATCH", "POST"]


def test_expired_sign_in_asks_for_reconnect(monkeypatch):
    import httpx

    db, _calls, run = run_with_google(
        monkeypatch, lambda r: httpx.Response(400, json={"error": "invalid_grant"}), dict(CONNECTED)
    )
    with pytest.raises(gc.CalendarError, match="reconnect"):
        run(gc.remove_event(db, "evt1"))
    assert db.google_calendar.doc["needs_reconnect"] is True


def test_new_appointment_email_has_the_details():
    from mail import build_new_appointment_email

    appt = {"id": "a1", "booked_by": "Johan", **validate(form(), now=NOW)}
    subject, text, html = build_new_appointment_email(appt)
    assert subject == "New appointment · Dana Reyes · Wed, Dec 2 at 2:30 PM"
    for part in ("Wednesday, December 2, 2026", "2:30 PM – 3:00 PM (30 min)",
                 "New consignor consultation", "(617) 555-0142", "Bringing winter coats", "Johan"):
        assert part in text
        assert part.replace("&", "&amp;") in html
    assert 'href="tel:+16175550142"' in html


def test_new_appointment_email_escapes_what_staff_type():
    from mail import build_new_appointment_email

    appt = {"id": "a1", **validate(form(client_name="<b>Eve</b>", notes="5 > 3"), now=NOW)}
    _subject, _text, html = build_new_appointment_email(appt)
    assert "<b>Eve</b>" not in html and "&lt;b&gt;Eve&lt;/b&gt;" in html
    assert "5 &gt; 3" in html


def test_emails_go_to_owner_and_boutique_once_each(monkeypatch):
    from routes.appointments import notify_recipients

    monkeypatch.setenv("ADMIN_EMAIL", "Shop@Example.com")
    assert notify_recipients({"owner_email": "owner@example.com"}) == ["owner@example.com", "shop@example.com"]
    assert notify_recipients({"owner_email": "shop@example.com"}) == ["shop@example.com"]
    assert notify_recipients({"owner_email": "", "boutique_email": ""}) == []


def test_emails_declare_utf8_so_dashes_and_dots_show_correctly():
    from mail import build_invite_email, build_new_appointment_email

    appt = {"id": "a1", **validate(form(), now=NOW)}
    _s, _t, html = build_new_appointment_email(appt)
    assert '<meta charset="utf-8" />' in html
    _s, _t, invite = build_invite_email(name="Ana", email="ana@example.com", password="x", role="retail")
    assert '<meta charset="utf-8" />' in invite


def test_both_emails_use_the_brand_footer_with_their_own_reason():
    from mail import build_invite_email, build_new_appointment_email

    appt = {"id": "a1", **validate(form(), now=NOW)}
    _s, _t, html = build_new_appointment_email(appt)
    _s, _t, invite = build_invite_email(name="Ana", email="ana@example.com", password="x", role="retail")
    for page in (html, invite):
        assert "Boutique consignment · 38 Central Sq., Bridgewater, MA" in page
    assert "listed for appointment notices in Settings → Shop" in html
    assert "an admin added you to the team" in invite


def test_consignor_link_is_optional_and_trimmed():
    assert validate(form(), now=NOW)["consignor_id"] == ""
    assert validate(form(consignor_id=" 2004 "), now=NOW)["consignor_id"] == "2004"


class _Consignors:
    def __init__(self, ids):
        self.ids = set(ids)

    async def find_one(self, query, _projection=None):
        cid = query.get("consignor_id")
        return {"consignor_id": cid} if cid in self.ids else None


class _Db:
    def __init__(self, ids):
        self.consignors = _Consignors(ids)


def test_only_real_consignors_can_be_linked():
    db = _Db({"2004"})
    assert asyncio.run(_check_consignor(db, "2004")) == "2004"
    assert asyncio.run(_check_consignor(db, "  ")) == ""
    with pytest.raises(HTTPException) as missing:
        asyncio.run(_check_consignor(db, "9999"))
    assert "9999" in missing.value.detail
    with pytest.raises(HTTPException):
        asyncio.run(_check_consignor(db, "HOUSE"))


def test_linked_consignor_shows_on_the_calendar_event():
    appt = {"id": "a1", **validate(form(consignor_id="2004"), now=NOW)}
    assert "Consignor: 2004" in gc.event_body(appt)["description"]
    plain = {"id": "a2", **validate(form(), now=NOW)}
    assert "Consignor:" not in gc.event_body(plain)["description"]
