"""Outbound email.

``MAIL_PROVIDER`` selects the transport:
- ``brevo`` / ``resend``  HTTPS APIs — use these on Render's free tier, which
                          blocks outbound SMTP ports (25/465/587).
- ``smtp``                any SMTP server (paid hosts / self-hosted).
- ``console``             log messages instead of sending (development).
- empty                   email disabled.

Delivery never blocks or fails a request: messages are sent on a background
thread and failures are logged.
"""
import base64
import html
import json
import smtplib
import ssl
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage

ORANGE = "#F47920"
INK = "#161616"
RESEND_BATCH_SIZE = 100
PARALLEL_SENDS = 4  # concurrent API calls for providers without a batch endpoint


class Mailer:
    def __init__(self, config, logger):
        self.config = config
        self.logger = logger
        self.provider = config["MAIL_PROVIDER"]
        self.sent = []  # populated in console mode; used by tests

    @property
    def enabled(self):
        return bool(self.provider)

    def send(self, to, subject, body_html, attachments=None):
        """Queue an email. ``attachments``: list of dicts with filename, content (bytes), content_type."""
        if not self.enabled or not to:
            return
        attachments = attachments or []
        if self.config["MAIL_ASYNC"] and self.provider != "console":
            threading.Thread(target=self._deliver, args=(to, subject, body_html, attachments), daemon=True).start()
        else:
            self._deliver(to, subject, body_html, attachments)

    def _deliver(self, to, subject, body_html, attachments=()):
        try:
            self._deliver_one(to, subject, body_html, attachments)
        except Exception as exc:  # never let email break the request
            self.logger.error("Email to %s failed via %s: %s", to, self.provider, exc)

    def _deliver_one(self, to, subject, body_html, attachments=()):
        """Send one email now. Raises on failure."""
        if self.provider == "console":
            names = [a["filename"] for a in attachments]
            self.sent.append({"to": to, "subject": subject, "html": body_html, "attachments": names})
            self.logger.info("[mail:console] to=%s subject=%s attachments=%s", to, subject, names)
            return
        if self.provider == "brevo":
            self._post_json(
                "https://api.brevo.com/v3/smtp/email",
                {"api-key": self.config["BREVO_API_KEY"], "accept": "application/json"},
                {
                    "sender": {"name": self.config["MAIL_FROM_NAME"], "email": self.config["MAIL_FROM"]},
                    "to": [{"email": to}],
                    "subject": subject,
                    "htmlContent": body_html,
                    **(
                        {"attachment": [{"name": a["filename"], "content": _b64(a)} for a in attachments]}
                        if attachments
                        else {}
                    ),
                },
            )
        elif self.provider == "resend":
            self._post_json(
                "https://api.resend.com/emails",
                {"Authorization": f"Bearer {self.config['RESEND_API_KEY']}"},
                {
                    **self._resend_message(to, subject, body_html),
                    **(
                        {"attachments": [{"filename": a["filename"], "content": _b64(a)} for a in attachments]}
                        if attachments
                        else {}
                    ),
                },
            )
        elif self.provider == "smtp":
            with self._smtp_connection() as server:
                server.send_message(self._smtp_message(to, subject, body_html, attachments))
        else:
            raise RuntimeError(f"Unknown MAIL_PROVIDER '{self.provider}'")
        self.logger.info("Email sent to %s (%s)", to, subject)

    def send_many(self, messages):
        """Send many emails now, in as few provider calls as possible, and report the outcome.

        ``messages`` is a list of (to, subject, body_html). Unlike ``send`` this waits for
        delivery (serverless hosts stop background threads once the response is sent).
        Returns the addresses that could not be sent.
        """
        if not self.enabled:
            return [to for to, _subject, _html in messages]
        failed = []
        if self.provider == "resend":
            # Resend's batch endpoint takes up to 100 emails per call.
            for start in range(0, len(messages), RESEND_BATCH_SIZE):
                chunk = messages[start : start + RESEND_BATCH_SIZE]
                try:
                    self._post_json(
                        "https://api.resend.com/emails/batch",
                        {"Authorization": f"Bearer {self.config['RESEND_API_KEY']}"},
                        [self._resend_message(to, subject, body) for to, subject, body in chunk],
                    )
                except Exception as exc:
                    self.logger.error("Batch email to %d recipients failed via resend: %s", len(chunk), exc)
                    failed.extend(to for to, _subject, _html in chunk)
        elif self.provider == "smtp":
            # One connection for the whole send.
            try:
                with self._smtp_connection() as server:
                    for to, subject, body in messages:
                        try:
                            server.send_message(self._smtp_message(to, subject, body))
                        except smtplib.SMTPException as exc:
                            self.logger.error("Email to %s failed via smtp: %s", to, exc)
                            failed.append(to)
            except Exception as exc:
                self.logger.error("SMTP connection failed: %s", exc)
                return [to for to, _subject, _html in messages]
        else:
            def attempt(message):
                try:
                    self._deliver_one(*message)
                    return None
                except Exception as exc:
                    self.logger.error("Email to %s failed via %s: %s", message[0], self.provider, exc)
                    return message[0]

            workers = 1 if self.provider == "console" else PARALLEL_SENDS
            with ThreadPoolExecutor(max_workers=workers) as pool:
                failed = [to for to in pool.map(attempt, messages) if to]
        self.logger.info("Sent %d of %d emails", len(messages) - len(failed), len(messages))
        return failed

    def _resend_message(self, to, subject, body_html):
        return {
            "from": f"{self.config['MAIL_FROM_NAME']} <{self.config['MAIL_FROM']}>",
            "to": [to],
            "subject": subject,
            "html": body_html,
        }

    def _post_json(self, url, headers, payload):
        request = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", **headers},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                response.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc

    def _smtp_message(self, to, subject, body_html, attachments=()):
        message = EmailMessage()
        message["From"] = f"{self.config['MAIL_FROM_NAME']} <{self.config['MAIL_FROM']}>"
        message["To"] = to
        message["Subject"] = subject
        message.set_content("This message requires an HTML-capable email client.")
        message.add_alternative(body_html, subtype="html")
        for item in attachments:
            maintype, _, subtype = (item.get("content_type") or "application/octet-stream").partition("/")
            message.add_attachment(item["content"], maintype=maintype, subtype=subtype or "octet-stream", filename=item["filename"])
        return message

    def _smtp_connection(self):
        host, port = self.config["SMTP_HOST"], self.config["SMTP_PORT"]
        context = ssl.create_default_context()
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=15, context=context)
        else:
            server = smtplib.SMTP(host, port, timeout=15)
            server.starttls(context=context)
        if self.config["SMTP_USERNAME"]:
            try:
                server.login(self.config["SMTP_USERNAME"], self.config["SMTP_PASSWORD"])
            except Exception:
                server.close()
                raise
        return server


def _b64(attachment):
    return base64.b64encode(attachment["content"]).decode("ascii")


def render_email(heading, paragraphs, details=None, closing="Regards,<br><strong>AIC MUJ Incubation Foundation</strong>", action=None):
    """Build a simple branded HTML email. ``paragraphs`` and ``details`` values are escaped.
    ``action`` is an optional (label, url) button shown after the paragraphs."""
    esc = html.escape
    body = "".join(f'<p style="margin:0 0 14px;line-height:1.55;white-space:pre-line">{esc(p)}</p>' for p in paragraphs)
    if action:
        label, url = action
        body += (
            f'<p style="margin:6px 0 18px"><a href="{esc(url, quote=True)}" style="display:inline-block;background:{ORANGE};'
            f'color:#FFFFFF;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:6px">{esc(label)}</a></p>'
            f'<p style="margin:0 0 14px;line-height:1.55;font-size:13px;color:#6B6B6B">Or open this link: '
            f'<a href="{esc(url, quote=True)}" style="color:#6B6B6B;word-break:break-all">{esc(url)}</a></p>'
        )
    rows = ""
    if details:
        rows = "".join(
            f'<tr><td style="padding:8px 12px 8px 0;color:#6B6B6B;white-space:nowrap;vertical-align:top">{esc(label)}</td>'
            f'<td style="padding:8px 0;color:{INK};font-weight:600">{esc(str(value or "—"))}</td></tr>'
            for label, value in details
        )
        rows = f'<table style="border-collapse:collapse;margin:4px 0 18px;font-size:14px">{rows}</table>'
    return f"""<!doctype html><html><body style="margin:0;background:#F6F4F1;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:{INK}">
<div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:8px;overflow:hidden;border:1px solid #E7E3DD">
<div style="height:4px;background:{ORANGE}"></div>
<div style="padding:28px 28px 8px">
<div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6B6B6B;margin-bottom:10px">AIC MUJ Incubation Foundation</div>
<h1 style="font-size:20px;line-height:1.3;margin:0 0 16px">{esc(heading)}</h1>
{body}{rows}
<p style="margin:0 0 24px;line-height:1.55">{closing}</p>
</div>
<div style="padding:14px 28px;background:#FAF8F5;border-top:1px solid #E7E3DD;font-size:12px;color:#6B6B6B">Manipal University Jaipur · This is an automated message.</div>
</div></body></html>"""
