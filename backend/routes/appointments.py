"""Appointments — client visits booked by staff, mirrored to Google Calendar."""
from __future__ import annotations

import os
import re
import secrets
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, EmailStr, Field

import google_calendar as gc
from auth import get_current_user, require_roles
from floor_operator import SHARED_SHOP_EMAIL
from mail import build_new_appointment_email, send_email
from boutique_settings import SHOP_TZ
from floor_operator import operator_from_request
from house_stock import is_house_consignor_id

router = APIRouter(prefix="/api/appointments", tags=["appointments"])

# Order matches the booking menu.
PURPOSES: dict[str, str] = {
    "consultation": "New consignor consultation",
    "personal_shopping": "Personal shopping",
    "drop_off": "Consignment drop-off",
    "pickup": "Pick up unsold items",
    "other": "Other",
}
DURATIONS = (15, 30, 45, 60, 90)
PurposeKey = Literal["consultation", "personal_shopping", "drop_off", "pickup", "other"]


class AppointmentIn(BaseModel):
    client_name: str = Field(..., max_length=120)
    phone: str = Field(..., max_length=40)
    purpose: PurposeKey
    purpose_other: str = Field("", max_length=120)
    date: str  # YYYY-MM-DD, shop time
    time: str  # HH:MM, 24-hour, shop time
    duration_min: int = 30
    notes: str = Field("", max_length=2000)
    # Optional link to an existing consignor (their ID, e.g. "2004").
    consignor_id: str = Field("", max_length=40)


class ConsignorLinkIn(BaseModel):
    consignor_id: str = Field("", max_length=40)


class CancelIn(BaseModel):
    reason: str = Field("", max_length=500)


class NotifyEmailsIn(BaseModel):
    owner_email: EmailStr | Literal[""] = ""
    boutique_email: EmailStr | Literal[""] = ""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def phone_digits(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    return digits


def format_phone(raw: str) -> str:
    d = phone_digits(raw)
    if len(d) != 10:
        return (raw or "").strip()
    return f"({d[:3]}) {d[3:6]}-{d[6:]}"


def purpose_label(purpose: str, other: str = "") -> str:
    if purpose == "other":
        return (other or "").strip() or "Other"
    return PURPOSES.get(purpose, "Appointment")


def appointment_times(day: str, hhmm: str, duration_min: int) -> tuple[datetime, datetime]:
    """Shop-local start and end for a date, time and length."""
    try:
        d = date.fromisoformat(day)
    except ValueError as e:
        raise ValueError("Choose a date") from e
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", hhmm or "")
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        raise ValueError("Choose a time")
    if duration_min not in DURATIONS:
        raise ValueError("Length must be 15, 30, 45, 60 or 90 minutes")
    start = datetime.combine(d, time(int(m.group(1)), int(m.group(2))), tzinfo=SHOP_TZ)
    return start, start + timedelta(minutes=duration_min)


def validate(body: AppointmentIn, *, now: datetime | None = None) -> dict:
    """Clean the form into stored fields, or raise ValueError with a staff-facing message."""
    name = " ".join((body.client_name or "").split())
    if not name:
        raise ValueError("Add the client's name")
    if len(phone_digits(body.phone)) < 10:
        raise ValueError("Add a 10-digit phone number")
    other = (body.purpose_other or "").strip()
    if body.purpose == "other" and not other:
        raise ValueError("Describe the purpose of the visit")
    start, end = appointment_times(body.date, body.time, body.duration_min)
    if start < (now or _now()) - timedelta(minutes=5):
        raise ValueError("That time has already passed")
    return {
        "client_name": name,
        "phone": format_phone(body.phone),
        "purpose": body.purpose,
        "purpose_other": other if body.purpose == "other" else "",
        "purpose_label": purpose_label(body.purpose, other),
        "date": start.date().isoformat(),
        "time": start.strftime("%H:%M"),
        "duration_min": body.duration_min,
        "starts_at": start.isoformat(),
        "ends_at": end.isoformat(),
        # UTC copies sort and compare correctly across daylight-saving changes.
        "starts_utc": start.astimezone(timezone.utc).isoformat(),
        "ends_utc": end.astimezone(timezone.utc).isoformat(),
        "notes": (body.notes or "").strip(),
        "consignor_id": (body.consignor_id or "").strip(),
    }


async def _check_consignor(db, consignor_id: str) -> str:
    """Return the ID when it names a real consignor ("" stays ""), else raise a 400."""
    cid = (consignor_id or "").strip()
    if not cid:
        return ""
    if is_house_consignor_id(cid):
        raise HTTPException(status_code=400, detail="House stock can't be linked to an appointment")
    found = await db.consignors.find_one({"consignor_id": cid}, {"_id": 0, "consignor_id": 1})
    if not found:
        raise HTTPException(status_code=400, detail=f"No consignor with ID {cid}")
    return found["consignor_id"]


def _who(request: Request, user: dict) -> str:
    return operator_from_request(request) or user.get("name") or user.get("email") or ""


async def _sync_push(db, appt: dict) -> dict:
    try:
        event_id = await gc.push_event(db, appt)
        return {
            "google_event_id": event_id,
            "calendar_status": "synced",
            "calendar_error": "",
            "calendar_synced_at": _now().isoformat(),
        }
    except gc.CalendarError as e:
        if str(e) == "not_connected":
            return {"calendar_status": "not_connected", "calendar_error": ""}
        return {"calendar_status": "failed", "calendar_error": str(e)}
    except Exception:
        return {"calendar_status": "failed", "calendar_error": "Couldn't reach Google Calendar."}


async def _sync_remove(db, appt: dict) -> dict:
    event_id = appt.get("google_event_id")
    if not event_id:
        # Never made it onto Google Calendar, so there's nothing to remove.
        return {"calendar_status": "not_connected", "calendar_error": ""}
    try:
        await gc.remove_event(db, event_id)
        return {
            "google_event_id": None,
            "calendar_status": "removed",
            "calendar_error": "",
            "calendar_synced_at": _now().isoformat(),
        }
    except gc.CalendarError as e:
        msg = (
            "Google Calendar isn't connected, so the event is still on the calendar."
            if str(e) == "not_connected"
            else str(e)
        )
        return {"calendar_status": "failed", "calendar_error": msg}
    except Exception:
        return {"calendar_status": "failed", "calendar_error": "Couldn't reach Google Calendar."}


async def _get(db, appointment_id: str) -> dict:
    doc = await db.appointments.find_one({"id": appointment_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Appointment not found")
    return doc


def default_boutique_email() -> str:
    return (os.environ.get("ADMIN_EMAIL") or SHARED_SHOP_EMAIL).strip().lower()


def notify_recipients(conn: dict) -> list[str]:
    """Owner and boutique addresses for new-appointment emails, without duplicates."""
    boutique = conn.get("boutique_email")
    if boutique is None:
        boutique = default_boutique_email()
    out: list[str] = []
    for email in (conn.get("owner_email") or "", boutique or ""):
        email = email.strip().lower()
        if email and email not in out:
            out.append(email)
    return out


async def _email_new_appointment(db, appt: dict) -> None:
    """Runs after the booking response so a slow mail server never holds up staff."""
    import asyncio

    recipients = notify_recipients(await gc.get_connection(db))
    if not recipients:
        status = "no_recipients"
    else:
        subject, text, html = build_new_appointment_email(appt)
        results = [
            await asyncio.to_thread(send_email, to=to, subject=subject, text=text, html=html)
            for to in recipients
        ]
        if all(r.get("delivered") for r in results):
            status = "sent"
        elif any(r.get("reason") == "mail_not_configured" for r in results):
            status = "not_configured"
        else:
            status = "failed"
    await db.appointments.update_one(
        {"id": appt["id"]},
        {"$set": {"email_status": status, "emailed_to": recipients, "emailed_at": _now().isoformat()}},
    )


def _frontend() -> str:
    return (os.environ.get("FRONTEND_URL") or "http://localhost:3000").rstrip("/")


# ---------------------------------------------------------------------------
# Google Calendar connection (declared before /{appointment_id} routes)
# ---------------------------------------------------------------------------


@router.get("/options")
async def options(_u: dict = Depends(get_current_user)):
    return {
        "purposes": [{"value": k, "label": v} for k, v in PURPOSES.items()],
        "durations": list(DURATIONS),
        "default_duration": 30,
    }


@router.get("/calendar/status")
async def calendar_status(request: Request, _u: dict = Depends(get_current_user)):
    conn = await gc.get_connection(request.app.state.db)
    return {
        "configured": gc.configured(),
        "connected": gc.is_connected(conn),
        "needs_reconnect": bool(conn.get("needs_reconnect")),
        "account_email": conn.get("account_email") or "",
        "owner_email": conn.get("owner_email") or "",
        "boutique_email": (
            conn["boutique_email"] if conn.get("boutique_email") is not None else default_boutique_email()
        ),
        "connected_at": conn.get("connected_at"),
    }


@router.get("/calendar/connect")
async def calendar_connect(request: Request):
    """Browser redirect to Google; auth comes from the cookie or ?token=."""
    user = await get_current_user(request)
    if (user.get("role") or "").lower() != "admin":
        raise HTTPException(status_code=403, detail="Requires one of: admin")
    if not gc.configured():
        raise HTTPException(status_code=400, detail="Google Calendar isn't set up on the server.")
    state = secrets.token_urlsafe(24)
    await request.app.state.db.google_oauth_state.insert_one(
        # A real datetime so the TTL index clears unused states after 15 minutes.
        {"state": state, "created_at": _now()}
    )
    return RedirectResponse(url=gc.authorize_url(state), status_code=302)


@router.get("/calendar/callback")
async def calendar_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
):
    db = request.app.state.db
    back = f"{_frontend()}/settings?google="
    if error or not code or not state:
        return RedirectResponse(url=back + "error", status_code=302)
    found = await db.google_oauth_state.find_one_and_delete({"state": state})
    if not found:
        return RedirectResponse(url=back + "invalid_state", status_code=302)
    try:
        tokens = await gc.exchange_code(code)
    except gc.CalendarError:
        return RedirectResponse(url=back + "token_error", status_code=302)
    await db.google_calendar.update_one(
        {"_id": gc.CONNECTION_ID}, {"$set": tokens}, upsert=True
    )
    return RedirectResponse(url=back + "connected", status_code=302)


@router.post("/calendar/disconnect")
async def calendar_disconnect(request: Request, _o: dict = Depends(require_roles("admin"))):
    db = request.app.state.db
    conn = await gc.get_connection(db)
    await gc.revoke(conn)
    # Keep the owner's email so reconnecting doesn't lose it.
    await db.google_calendar.update_one(
        {"_id": gc.CONNECTION_ID},
        {
            "$unset": {
                "access_token": "",
                "refresh_token": "",
                "expires_at": "",
                "account_email": "",
                "connected_at": "",
                "needs_reconnect": "",
            }
        },
    )
    return {"ok": True}


@router.put("/notify-emails")
async def update_notify_emails(
    body: NotifyEmailsIn,
    request: Request,
    _o: dict = Depends(require_roles("admin")),
):
    """Owner (invited on Google Calendar + emailed) and boutique (emailed) addresses."""
    emails = {
        "owner_email": (body.owner_email or "").strip().lower(),
        "boutique_email": (body.boutique_email or "").strip().lower(),
    }
    await request.app.state.db.google_calendar.update_one(
        {"_id": gc.CONNECTION_ID}, {"$set": emails}, upsert=True
    )
    return emails


# ---------------------------------------------------------------------------
# Appointments
# ---------------------------------------------------------------------------


@router.get("")
async def list_appointments(
    request: Request,
    view: Literal["upcoming", "past", "cancelled"] = Query("upcoming"),
    _u: dict = Depends(get_current_user),
):
    db = request.app.state.db
    now = _now().isoformat()
    if view == "cancelled":
        q, order, limit = {"status": "cancelled"}, -1, 200
    elif view == "past":
        q, order, limit = {"status": "scheduled", "ends_utc": {"$lt": now}}, -1, 200
    else:
        q, order, limit = {"status": "scheduled", "ends_utc": {"$gte": now}}, 1, 500
    return await db.appointments.find(q, {"_id": 0}).sort("starts_utc", order).to_list(limit)


@router.post("")
async def create_appointment(
    body: AppointmentIn,
    request: Request,
    background: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    db = request.app.state.db
    try:
        fields = validate(body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    fields["consignor_id"] = await _check_consignor(db, fields["consignor_id"])
    now = _now().isoformat()
    doc = {
        "id": str(uuid.uuid4()),
        **fields,
        "status": "scheduled",
        "booked_by": _who(request, user),
        "created_by": user.get("email") or "",
        "created_at": now,
        "updated_at": now,
        "history": [{"action": "booked", "at": now, "by": _who(request, user)}],
        "google_event_id": None,
    }
    doc.update(await _sync_push(db, doc))
    await db.appointments.insert_one(doc)
    doc.pop("_id", None)
    background.add_task(_email_new_appointment, db, dict(doc))
    return doc


@router.put("/{appointment_id}")
async def update_appointment(
    appointment_id: str,
    body: AppointmentIn,
    request: Request,
    user: dict = Depends(get_current_user),
):
    """Reschedule or edit an appointment."""
    db = request.app.state.db
    current = await _get(db, appointment_id)
    if current.get("status") == "cancelled":
        raise HTTPException(status_code=400, detail="This appointment was cancelled. Book a new one.")
    try:
        fields = validate(body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    fields["consignor_id"] = await _check_consignor(db, fields["consignor_id"])
    now = _now().isoformat()
    moved = fields["starts_at"] != current.get("starts_at") or fields["ends_at"] != current.get("ends_at")
    entry = {
        "action": "rescheduled" if moved else "edited",
        "at": now,
        "by": _who(request, user),
    }
    if moved:
        entry["from_starts_at"] = current.get("starts_at")
    updated = {**current, **fields, "updated_at": now}
    updated["history"] = [*current.get("history", []), entry]
    updated.update(await _sync_push(db, updated))
    await db.appointments.replace_one({"id": appointment_id}, updated)
    return updated


@router.put("/{appointment_id}/consignor")
async def link_consignor(
    appointment_id: str,
    body: ConsignorLinkIn,
    request: Request,
    user: dict = Depends(get_current_user),
):
    """Link (or unlink, with "") a consignor without touching the time or the calendar."""
    db = request.app.state.db
    current = await _get(db, appointment_id)
    cid = await _check_consignor(db, body.consignor_id)
    if cid == (current.get("consignor_id") or ""):
        return current
    now = _now().isoformat()
    entry = {"action": "linked" if cid else "unlinked", "at": now, "by": _who(request, user)}
    if cid:
        entry["consignor_id"] = cid
    await db.appointments.update_one(
        {"id": appointment_id},
        {"$set": {"consignor_id": cid, "updated_at": now}, "$push": {"history": entry}},
    )
    return {**current, "consignor_id": cid, "updated_at": now, "history": [*current.get("history", []), entry]}


@router.post("/{appointment_id}/cancel")
async def cancel_appointment(
    appointment_id: str,
    body: CancelIn,
    request: Request,
    user: dict = Depends(get_current_user),
):
    db = request.app.state.db
    current = await _get(db, appointment_id)
    if current.get("status") == "cancelled":
        return current
    now = _now().isoformat()
    updated = {
        **current,
        "status": "cancelled",
        "cancelled_at": now,
        "cancel_reason": (body.reason or "").strip(),
        "updated_at": now,
        "history": [
            *current.get("history", []),
            {"action": "cancelled", "at": now, "by": _who(request, user)},
        ],
    }
    updated.update(await _sync_remove(db, updated))
    await db.appointments.replace_one({"id": appointment_id}, updated)
    return updated


@router.post("/{appointment_id}/sync")
async def retry_calendar_sync(
    appointment_id: str,
    request: Request,
    _u: dict = Depends(get_current_user),
):
    """Try the Google Calendar update again after a failure."""
    db = request.app.state.db
    current = await _get(db, appointment_id)
    if current.get("status") == "cancelled":
        result = await _sync_remove(db, current)
    else:
        result = await _sync_push(db, current)
    await db.appointments.update_one({"id": appointment_id}, {"$set": result})
    return {**current, **result}
