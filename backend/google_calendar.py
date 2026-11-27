"""Google Calendar sync for appointments.

The boutique's Google account is connected once from Settings (OAuth, offline
access). Each appointment becomes an event on that account's main calendar,
with the owner's email added as a guest so it also lands on the owner's
calendar. Rescheduling updates the event and cancelling deletes it; Google
emails the owner about each change (sendUpdates=all).

Calendar sync never blocks booking: if Google is not connected or a call
fails, the appointment is still saved and marked so staff can retry.
"""
from __future__ import annotations

import base64
import json
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
SCOPES = "openid email https://www.googleapis.com/auth/calendar.events"
SHOP_TIMEZONE = "America/New_York"
CONNECTION_ID = "default"


class CalendarError(Exception):
    """A Google Calendar call failed; the message is shown to staff."""


def configured() -> bool:
    return bool(
        os.environ.get("GOOGLE_CLIENT_ID")
        and os.environ.get("GOOGLE_CLIENT_SECRET")
        and os.environ.get("GOOGLE_REDIRECT_URI")
    )


def authorize_url(state: str) -> str:
    params = {
        "client_id": os.environ["GOOGLE_CLIENT_ID"],
        "redirect_uri": os.environ["GOOGLE_REDIRECT_URI"],
        "response_type": "code",
        "scope": SCOPES,
        "access_type": "offline",
        # Always ask, so Google returns a refresh token on every connect.
        "prompt": "consent",
        "include_granted_scopes": "true",
        "state": state,
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def _email_from_id_token(id_token: str | None) -> str:
    """Read the signed-in address from the id_token Google just returned to us."""
    if not id_token:
        return ""
    try:
        payload = id_token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload)).get("email", "") or ""
    except Exception:
        return ""


def _expiry(expires_in) -> str:
    seconds = int(expires_in or 3600)
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


async def exchange_code(code: str) -> dict:
    """Swap the OAuth code for tokens. Returns the fields to store."""
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post(
            TOKEN_URL,
            data={
                "code": code,
                "client_id": os.environ["GOOGLE_CLIENT_ID"],
                "client_secret": os.environ["GOOGLE_CLIENT_SECRET"],
                "redirect_uri": os.environ["GOOGLE_REDIRECT_URI"],
                "grant_type": "authorization_code",
            },
        )
    if r.status_code >= 300:
        raise CalendarError("Google didn't finish connecting.")
    data = r.json()
    if not data.get("refresh_token"):
        raise CalendarError("Google didn't grant offline access. Connect again.")
    return {
        "access_token": data["access_token"],
        "refresh_token": data["refresh_token"],
        "expires_at": _expiry(data.get("expires_in")),
        "account_email": _email_from_id_token(data.get("id_token")),
        "connected_at": datetime.now(timezone.utc).isoformat(),
        "needs_reconnect": False,
    }


async def get_connection(db) -> dict:
    return await db.google_calendar.find_one({"_id": CONNECTION_ID}) or {}


def is_connected(conn: dict) -> bool:
    return bool(conn.get("refresh_token")) and not conn.get("needs_reconnect")


async def _access_token(db, conn: dict) -> str:
    """Return a valid access token, refreshing it when it is about to expire."""
    try:
        exp = datetime.fromisoformat(conn.get("expires_at") or "")
        fresh = exp > datetime.now(timezone.utc) + timedelta(minutes=2)
    except ValueError:
        fresh = False
    if fresh and conn.get("access_token"):
        return conn["access_token"]

    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post(
            TOKEN_URL,
            data={
                "client_id": os.environ["GOOGLE_CLIENT_ID"],
                "client_secret": os.environ["GOOGLE_CLIENT_SECRET"],
                "refresh_token": conn["refresh_token"],
                "grant_type": "refresh_token",
            },
        )
    if r.status_code >= 300:
        try:
            err = r.json().get("error")
        except Exception:
            err = None
        if err in ("invalid_grant", "unauthorized_client"):
            await db.google_calendar.update_one(
                {"_id": CONNECTION_ID}, {"$set": {"needs_reconnect": True}}
            )
            raise CalendarError(
                "Google Calendar sign-in expired. An admin can reconnect it in Settings → Shop."
            )
        raise CalendarError("Couldn't reach Google Calendar. Try again in a moment.")
    data = r.json()
    updates = {
        "access_token": data["access_token"],
        "expires_at": _expiry(data.get("expires_in")),
    }
    await db.google_calendar.update_one({"_id": CONNECTION_ID}, {"$set": updates})
    return data["access_token"]


def _local_iso(dt_str: str) -> str:
    """Event times as wall-clock time; Google applies SHOP_TIMEZONE to them."""
    return datetime.fromisoformat(dt_str).replace(tzinfo=None).isoformat(timespec="seconds")


def event_body(appt: dict, owner_email: str = "", account_email: str = "") -> dict:
    purpose = appt.get("purpose_label") or appt.get("purpose") or "Appointment"
    lines = [
        f"Client: {appt.get('client_name', '')}",
        f"Phone: {appt.get('phone_display') or appt.get('phone', '')}",
        f"Purpose: {purpose}",
    ]
    if appt.get("consignor_id"):
        lines.append(f"Consignor: {appt['consignor_id']}")
    if appt.get("notes"):
        lines.append(f"Notes: {appt['notes']}")
    if appt.get("booked_by"):
        lines.append(f"Booked by {appt['booked_by']} in The Elegant Exchange")
    body = {
        "summary": f"{purpose} · {appt.get('client_name', '')}",
        "description": "\n".join(lines),
        "start": {"dateTime": _local_iso(appt["starts_at"]), "timeZone": SHOP_TIMEZONE},
        "end": {"dateTime": _local_iso(appt["ends_at"]), "timeZone": SHOP_TIMEZONE},
        "extendedProperties": {"private": {"ee_appointment_id": appt["id"]}},
        "attendees": [],
    }
    owner = (owner_email or "").strip().lower()
    if owner and owner != (account_email or "").strip().lower():
        body["attendees"] = [{"email": owner}]
    return body


async def _call(method: str, url: str, token: str, body: dict | None = None) -> httpx.Response:
    async with httpx.AsyncClient(timeout=20) as client:
        return await client.request(
            method,
            url,
            params={"sendUpdates": "all"},
            headers={"Authorization": f"Bearer {token}"},
            json=body,
        )


async def push_event(db, appt: dict) -> str:
    """Create or update the appointment's event. Returns the Google event id."""
    conn = await get_connection(db)
    if not is_connected(conn):
        raise CalendarError("not_connected")
    token = await _access_token(db, conn)
    body = event_body(appt, conn.get("owner_email", ""), conn.get("account_email", ""))
    event_id = appt.get("google_event_id")
    if event_id:
        r = await _call("PATCH", f"{EVENTS_URL}/{event_id}", token, body)
        if r.status_code in (404, 410):
            event_id = None  # deleted on Google's side; make a new one
        elif r.status_code < 300:
            return event_id
        else:
            raise CalendarError(f"Google Calendar didn't update the event ({r.status_code}).")
    r = await _call("POST", EVENTS_URL, token, body)
    if r.status_code >= 300:
        raise CalendarError(f"Google Calendar didn't add the event ({r.status_code}).")
    return r.json()["id"]


async def remove_event(db, event_id: str) -> None:
    """Delete the event; the owner gets Google's cancellation email."""
    if not event_id:
        return
    conn = await get_connection(db)
    if not is_connected(conn):
        raise CalendarError("not_connected")
    token = await _access_token(db, conn)
    r = await _call("DELETE", f"{EVENTS_URL}/{event_id}", token)
    if r.status_code >= 300 and r.status_code not in (404, 410):
        raise CalendarError(f"Google Calendar didn't remove the event ({r.status_code}).")


async def revoke(conn: dict) -> None:
    token = conn.get("refresh_token") or conn.get("access_token")
    if not token:
        return
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            await client.post(REVOKE_URL, data={"token": token})
    except Exception:
        pass
