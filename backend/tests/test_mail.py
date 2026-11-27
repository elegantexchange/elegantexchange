"""Email delivery: Resend first, SMTP as a fallback, and a clear result when neither is set."""
import httpx

import mail


def clear_mail_env(monkeypatch):
    for key in ("RESEND_API_KEY", "EMAIL_FROM", "SMTP_HOST", "SMTP_FROM", "MAIL_PREVIEW_DIR"):
        monkeypatch.delenv(key, raising=False)


def fake_resend(monkeypatch, response):
    sent = []

    def post(url, headers, json, timeout):
        sent.append({"url": url, "headers": headers, "json": json})
        return response

    monkeypatch.setattr(mail.httpx, "post", post)
    return sent


def test_resend_sends_html_and_text_from_the_shop_address(monkeypatch):
    clear_mail_env(monkeypatch)
    monkeypatch.setenv("RESEND_API_KEY", "re_test")
    monkeypatch.setenv("EMAIL_FROM", "The Elegant Exchange <shop@example.com>")
    monkeypatch.setenv("SMTP_HOST", "smtp.example.com")  # ignored when Resend is set
    sent = fake_resend(monkeypatch, httpx.Response(200, json={"id": "email_1"}))

    result = mail.send_email(to="Owner@Example.com", subject="New appointment", text="t", html="<p>h</p>")

    assert result == {"delivered": True}
    assert sent[0]["url"] == "https://api.resend.com/emails"
    assert sent[0]["headers"]["Authorization"] == "Bearer re_test"
    assert sent[0]["json"] == {
        "from": "The Elegant Exchange <shop@example.com>",
        "to": ["owner@example.com"],
        "subject": "New appointment",
        "html": "<p>h</p>",
        "text": "t",
    }


def test_resend_rejection_is_reported(monkeypatch):
    clear_mail_env(monkeypatch)
    monkeypatch.setenv("RESEND_API_KEY", "re_test")
    monkeypatch.setenv("EMAIL_FROM", "shop@example.com")
    fake_resend(monkeypatch, httpx.Response(403, json={"message": "The example.com domain is not verified."}))

    result = mail.send_email(to="owner@example.com", subject="s", text="t", html="h")

    assert result["delivered"] is False
    assert "domain is not verified" in result["reason"]


def test_resend_needs_a_from_address(monkeypatch):
    clear_mail_env(monkeypatch)
    monkeypatch.setenv("RESEND_API_KEY", "re_test")
    assert mail.mail_configured() is False
    assert mail.send_email(to="a@example.com", subject="s", text="t", html="h")["reason"] == "mail_not_configured"
