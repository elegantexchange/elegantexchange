"""Transactional email helpers (invite, etc.)."""
from __future__ import annotations

import logging
import os
import smtplib
from email.message import EmailMessage
from html import escape

import httpx

logger = logging.getLogger("elegant_exchange.mail")

STORE_NAME = "The Elegant Exchange"
MAGENTA = "#8B1F6B"
INK = "#1a1a1a"


RESEND_URL = "https://api.resend.com/emails"


def _resend_configured() -> bool:
    return bool(os.environ.get("RESEND_API_KEY") and _from_address())


def _smtp_configured() -> bool:
    return bool(os.environ.get("SMTP_HOST") and os.environ.get("SMTP_FROM"))


def _from_address() -> str:
    return (os.environ.get("EMAIL_FROM") or os.environ.get("SMTP_FROM") or "").strip()


def mail_configured() -> bool:
    return _resend_configured() or _smtp_configured()


def _frontend_url() -> str:
    return (os.environ.get("FRONTEND_URL") or "http://localhost:3000").rstrip("/")


def _footer_html(reason: str) -> str:
    """Shared email footer: shop name, address, and why the reader got the email."""
    return f"""          <tr>
            <td style="padding:20px 28px 26px;border-top:1px solid #eee;font-family:Helvetica,Arial,sans-serif;">
              <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:{MAGENTA};font-weight:700;">{STORE_NAME}</div>
              <div style="font-size:12px;color:#777;margin-top:4px;">Boutique consignment · 38 Central Sq., Bridgewater, MA</div>
              <div style="font-size:11px;color:#aaa;margin-top:12px;line-height:1.5;">{escape(reason)}</div>
            </td>
          </tr>"""


def _role_blurb(role: str) -> str:
    r = (role or "retail").lower()
    if r == "admin":
        return (
            "As Admin, you manage the shop setup (Square, commission split), "
            "invite the team, and have full access to floor ops, payouts, and analytics."
        )
    if r == "manager":
        return (
            "As Manager, you run day-to-day floor work plus analytics—"
            "consignors, inventory, sales, and store performance."
        )
    return (
        "As Retail, you’ll work the floor: consignors, inventory intake & tags, "
        "and logging sales so store and consignor cuts stay accurate."
    )


def build_invite_email(
    *,
    name: str,
    email: str,
    password: str,
    role: str,
    invited_by: str | None = None,
) -> tuple[str, str, str]:
    """Returns (subject, text_body, html_body)."""
    login_url = f"{_frontend_url()}/login"
    role_label = (role or "retail").capitalize()
    safe_name = escape(name or "there")
    safe_email = escape(email)
    safe_password = escape(password)
    safe_role = escape(role_label)
    blurb = escape(_role_blurb(role))
    byline = (
        f"Invited by {escape(invited_by)}."
        if invited_by
        else f"Welcome to {STORE_NAME}."
    )

    subject = f"You’re invited to {STORE_NAME}"

    text = f"""{STORE_NAME} — team invite

Hi {name or "there"},

{byline}

You’ve been added as {role_label}. Sign in here:
{login_url}

Email: {email}
Temporary password: {password}

On first sign-in you’ll set your own password. Then a short in-app guide will walk you through the workspace.

What this app is for
{STORE_NAME}’s back-of-house tool for consignment: track consignors and pieces, print tags, log sales, and (for admins) process payouts.

{_role_blurb(role)}

— {STORE_NAME}
"""

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="margin:0;padding:0;background:#f0f0f0;font-family:Georgia,'Times New Roman',serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f0f0f0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fcfcfc;border:1px solid #e8e8e8;border-radius:11px;overflow:hidden;">
          <tr>
            <td style="padding:28px 28px 12px;background:linear-gradient(135deg,#f7eef4 0%,#fcfcfc 55%);">
              <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:#6b6b6b;font-family:Helvetica,Arial,sans-serif;">Team invite</div>
              <div style="font-size:26px;color:{INK};margin-top:8px;font-weight:600;">{STORE_NAME}</div>
              <div style="font-size:14px;color:#666;margin-top:6px;font-family:Helvetica,Arial,sans-serif;">Back of house for boutique consignment</div>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 28px 24px;font-family:Helvetica,Arial,sans-serif;color:{INK};font-size:14px;line-height:1.55;">
              <p style="margin:16px 0 0;">Hi {safe_name},</p>
              <p style="margin:12px 0 0;color:#444;">{byline} You’ve been added as <strong style="color:{MAGENTA};">{safe_role}</strong>.</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border:1px solid #e8e8e8;border-radius:8px;">
                <tr>
                  <td style="padding:16px 18px;">
                    <div style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;color:#888;margin-bottom:8px;">Your login</div>
                    <div style="margin:0 0 6px;"><span style="color:#888;">Email</span><br/><strong>{safe_email}</strong></div>
                    <div style="margin:10px 0 0;"><span style="color:#888;">Temporary password</span><br/><strong style="font-family:ui-monospace,Menlo,monospace;">{safe_password}</strong></div>
                  </td>
                </tr>
              </table>

              <p style="margin:0 0 18px;">
                <a href="{escape(login_url)}" style="display:inline-block;background:{MAGENTA};color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;font-weight:700;">
                  Sign in
                </a>
              </p>

              <p style="margin:0 0 10px;color:#444;">
                On first sign-in you’ll choose your own password. After that, a short guide on the site walks you through the pages you’ll use.
              </p>

              <div style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;color:#888;margin:22px 0 8px;">How we use this app</div>
              <p style="margin:0 0 10px;color:#444;">
                Track consignors and inventory, print tags, log sales, and keep store vs consignor splits accurate. Managers also get analytics; admins handle payouts.
              </p>
              <p style="margin:0;color:#444;">{blurb}</p>
            </td>
          </tr>
{_footer_html("You're getting this because an admin added you to the team.")}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
"""
    return subject, text, html


def _clock(dt) -> str:
    return f"{dt.hour % 12 or 12}:{dt.minute:02d} {'PM' if dt.hour >= 12 else 'AM'}"


def _length(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes} min"
    if minutes == 60:
        return "1 hour"
    return f"{minutes // 60} hr {minutes % 60} min"


def build_new_appointment_email(appt: dict) -> tuple[str, str, str]:
    """Returns (subject, text_body, html_body) for a newly booked appointment."""
    from datetime import datetime

    start = datetime.fromisoformat(appt["starts_at"])
    end = datetime.fromisoformat(appt["ends_at"])
    day = f"{start:%A, %B} {start.day}, {start.year}"
    short_day = f"{start:%a, %b} {start.day}"
    when = f"{_clock(start)} – {_clock(end)}"
    name = appt.get("client_name") or "A client"
    purpose = appt.get("purpose_label") or "Appointment"
    phone = appt.get("phone") or ""
    tel = "".join(ch for ch in phone if ch.isdigit())
    notes = (appt.get("notes") or "").strip()
    booked_by = (appt.get("booked_by") or "").strip()
    link = f"{_frontend_url()}/appointments"

    subject = f"New appointment · {name} · {short_day} at {_clock(start)}"

    rows = [
        ("Date", day),
        ("Time", f"{when} ({_length(int(appt.get('duration_min') or 30))})"),
        ("Purpose", purpose),
        ("Phone", phone),
    ]
    if notes:
        rows.append(("Notes", notes))
    if booked_by:
        rows.append(("Booked by", booked_by))

    text = "\n".join(
        [
            f"New appointment — {STORE_NAME}",
            "",
            f"A new appointment was booked: {name}, {short_day} at {_clock(start)}.",
            "",
            *[f"{label}: {value}" for label, value in rows],
            "",
            f"See all appointments: {link}",
            "",
            f"— {STORE_NAME}",
        ]
    )

    def row_html(label: str, value: str) -> str:
        shown = escape(value).replace("\n", "<br/>")
        if label == "Phone" and len(tel) >= 10:
            shown = f'<a href="tel:+1{tel[-10:]}" style="color:{INK};text-decoration:none;">{escape(value)}</a>'
        return f"""
                <tr>
                  <td style="padding:9px 0;border-top:1px solid #eee;width:96px;vertical-align:top;font-size:10px;letter-spacing:0.16em;text-transform:uppercase;color:#888;">{escape(label)}</td>
                  <td style="padding:9px 0;border-top:1px solid #eee;vertical-align:top;color:{INK};font-size:14px;">{shown}</td>
                </tr>"""

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="margin:0;padding:0;background:#f0f0f0;font-family:Georgia,'Times New Roman',serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f0f0f0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fcfcfc;border:1px solid #e8e8e8;border-radius:11px;overflow:hidden;">
          <tr>
            <td style="padding:28px 28px 18px;background:linear-gradient(135deg,#f7eef4 0%,#fcfcfc 55%);">
              <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:{MAGENTA};font-family:Helvetica,Arial,sans-serif;font-weight:700;">New appointment</div>
              <div style="font-size:26px;color:{INK};margin-top:8px;font-weight:600;">{escape(name)}</div>
              <div style="font-size:15px;color:#444;margin-top:6px;font-family:Helvetica,Arial,sans-serif;">{escape(short_day)} · {escape(when)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 28px 24px;font-family:Helvetica,Arial,sans-serif;color:{INK};font-size:14px;line-height:1.5;">
              <p style="margin:14px 0 16px;color:#444;">A new appointment was booked at {STORE_NAME}.</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-bottom:1px solid #eee;">{"".join(row_html(l, v) for l, v in rows)}
              </table>
              <p style="margin:22px 0 0;">
                <a href="{escape(link)}" style="display:inline-block;background:{MAGENTA};color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;font-weight:700;">
                  View appointments
                </a>
              </p>
            </td>
          </tr>
{_footer_html("You're getting this because your email is listed for appointment notices in Settings → Shop.")}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
"""
    return subject, text, html


def send_email(*, to: str, subject: str, text: str, html: str) -> dict:
    """
    Send via Resend when RESEND_API_KEY is set, otherwise SMTP when configured.
    If neither is set, logs the message and returns delivered=False (dev-friendly).
    """
    to = (to or "").strip().lower()
    if not to:
        return {"delivered": False, "reason": "missing_recipient"}

    if not mail_configured():
        preview_dir = (os.environ.get("MAIL_PREVIEW_DIR") or "").strip()
        if preview_dir:
            # Local development: save the email so it can be opened in a browser.
            from datetime import datetime
            from pathlib import Path

            folder = Path(preview_dir)
            folder.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            path = folder / f"{stamp}-{to.replace('@', '_at_')}.html"
            path.write_text(html, encoding="utf-8")
            logger.info("Email not configured — saved email for %s to %s", to, path)
        logger.info(
            "Email not configured — email for %s (subject=%s)\n%s",
            to,
            subject,
            text,
        )
        return {
            "delivered": False,
            "reason": "mail_not_configured",
            "preview_text": text,
        }

    if _resend_configured():
        return _send_with_resend(to=to, subject=subject, text=text, html=html)

    host = os.environ["SMTP_HOST"]
    port = int(os.environ.get("SMTP_PORT") or "587")
    user = os.environ.get("SMTP_USER") or ""
    password = os.environ.get("SMTP_PASSWORD") or ""
    from_addr = os.environ["SMTP_FROM"]
    use_tls = (os.environ.get("SMTP_TLS") or "true").lower() in ("1", "true", "yes")

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = to
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")

    try:
        with smtplib.SMTP(host, port, timeout=20) as smtp:
            if use_tls:
                smtp.starttls()
            if user:
                smtp.login(user, password)
            smtp.send_message(msg)
        logger.info("Sent email to %s (%s)", to, subject)
        return {"delivered": True}
    except Exception as e:
        logger.exception("Failed to send email to %s", to)
        return {"delivered": False, "reason": str(e), "preview_text": text}


def _send_with_resend(*, to: str, subject: str, text: str, html: str) -> dict:
    """Send through Resend's HTTPS API (works on hosts that block SMTP ports)."""
    try:
        r = httpx.post(
            RESEND_URL,
            headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}"},
            json={
                "from": _from_address(),
                "to": [to],
                "subject": subject,
                "html": html,
                "text": text,
            },
            timeout=20,
        )
    except Exception as e:
        logger.exception("Resend request failed for %s", to)
        return {"delivered": False, "reason": f"Couldn't reach Resend ({e.__class__.__name__})", "preview_text": text}
    if r.status_code >= 300:
        try:
            detail = r.json().get("message") or r.text
        except Exception:
            detail = r.text
        logger.error("Resend rejected email to %s: %s %s", to, r.status_code, detail)
        return {"delivered": False, "reason": f"Resend: {detail}", "preview_text": text}
    logger.info("Sent email to %s via Resend (%s)", to, subject)
    return {"delivered": True}
