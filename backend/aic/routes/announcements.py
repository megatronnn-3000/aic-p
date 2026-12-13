"""Announcements: email one message (an event invite, a notice) to many startups.

Staff write the message once and choose who receives it: incubated startups,
graduated startups and/or pre-incubation startups, optionally only one sector.
Every startup gets its own copy (no shared To/CC list), greeted by name.

Sending waits for the provider (Mailer.send_many) so the response can say how
many emails went out; serverless hosts stop background threads once the
response is sent. Each send is recorded so staff can see what went to whom.
"""
from datetime import date, timedelta

from flask import Blueprint, current_app, g, jsonify
from sqlalchemy import and_, delete, false, func, select, update

from .. import db, forms, notifications
from ..auth import require_admin
from .common import error, json_body, svc, validation_error

bp = Blueprint("announcements", __name__, url_prefix="/api/admin/announcements")

GRADUATED_STAGE = forms.OPTIONS["graduatedStartupStage"]
DUPLICATE_WINDOW = timedelta(minutes=10)
TEST_PREFIX = "[Test] "

pre, inc, announcements = db.preincubation_applications, db.incubated_startups, db.announcements

# Who can receive an announcement. ``founder`` is a function of the row because
# pre-incubation applications keep the founder in founder_name or name.
AUDIENCES = {
    "incubation": {
        "label": "Incubated startups",
        "table": inc,
        "where": inc.c.stage != GRADUATED_STAGE,
        "founder": lambda row: row.founder,
    },
    "graduated": {
        "label": "Graduated startups",
        "table": inc,
        "where": inc.c.stage == GRADUATED_STAGE,
        "founder": lambda row: row.founder,
    },
    "preincubation": {
        "label": "Pre-incubation startups",
        "table": pre,
        "where": and_(pre.c.status == "Approved", pre.c.is_active.is_not(false())),
        "founder": lambda row: row.founder_name or row.name,
    },
}

FIELDS = [
    forms.Field("subject", "Subject", required=True, max_length=150),
    forms.Field("message", "Message", required=True, kind="long", max_length=5000),
    forms.Field("event_date", "Date", kind="date"),
    forms.Field("event_time", "Time", max_length=60),
    forms.Field("venue", "Venue", max_length=200),
    forms.Field("link_url", "Link", kind="url"),
    forms.Field("link_label", "Button text", max_length=40),
    forms.Field("sector", "Sector", max_length=150),
]
DEFAULT_LINK_LABEL = "Learn more"


# ---------- helpers ----------


def _clean(body):
    """Validate an announcement. Returns (clean, audiences, errors)."""
    clean, errors = forms.validate(FIELDS, body)
    audiences = body.get("audiences")
    if not isinstance(audiences, list):
        audiences = []
    audiences = [key for key in dict.fromkeys(audiences) if isinstance(key, str)]
    if not audiences:
        errors["audiences"] = "Choose who should receive this announcement."
    elif any(key not in AUDIENCES for key in audiences):
        errors["audiences"] = "Unknown audience."
    if clean.get("link_label") and not clean.get("link_url"):
        errors["link_url"] = "Add the link the button should open."
    return clean, audiences, errors


def _recipients(conn, audiences, sector=""):
    """Startups that will receive the announcement, one per email address.

    Returns (recipients, skipped): skipped lists startups without an email.
    """
    recipients, skipped, seen = [], [], set()
    for key in audiences:
        spec = AUDIENCES[key]
        table = spec["table"]
        condition = spec["where"]
        if sector:
            condition = and_(condition, func.lower(func.trim(table.c.sector)) == sector.strip().lower())
        for row in conn.execute(select(table).where(condition).order_by(table.c.startup_name)).all():
            email = (row.email or "").strip()
            if not email or not forms.EMAIL_RE.match(email):
                skipped.append(row.startup_name)
                continue
            if email.lower() in seen:
                continue
            seen.add(email.lower())
            recipients.append(
                {
                    "email": email,
                    "startup_name": row.startup_name,
                    "founder": spec["founder"](row) or "",
                    "audience": key,
                    "audience_label": spec["label"],
                }
            )
    return recipients, skipped


def _event_details(clean):
    details = []
    if clean.get("event_date"):
        details.append(("Date", date.fromisoformat(clean["event_date"]).strftime("%A, %d %B %Y")))
    if clean.get("event_time"):
        details.append(("Time", clean["event_time"]))
    if clean.get("venue"):
        details.append(("Venue", clean["venue"]))
    return details


def _email(clean, founder="", startup="", subject_prefix=""):
    link = (clean.get("link_label") or DEFAULT_LINK_LABEL, clean["link_url"]) if clean.get("link_url") else None
    return notifications.announcement(
        founder, startup, subject_prefix + clean["subject"], clean["message"], _event_details(clean), link
    )


def _sample_names(recipients):
    """Names to render the preview with: the first recipient, or a placeholder."""
    if recipients:
        return recipients[0]["founder"], recipients[0]["startup_name"]
    return "Founder name", "Startup"


def _serialize(row, with_recipients=False):
    item = db.serialize(row)
    item["audiences"] = [key for key in row.audiences.split(",") if key]
    item["audience_labels"] = [AUDIENCES[key]["label"] for key in item["audiences"] if key in AUDIENCES]
    item["failed"] = [email for email in row.failed.splitlines() if email]
    recipients = item.pop("recipients")
    if with_recipients:
        item["recipients"] = [
            dict(zip(("email", "startup_name"), line.split("\t", 1))) for line in recipients.splitlines() if line
        ]
    return item


def _get(conn, announcement_id):
    return conn.execute(select(announcements).where(announcements.c.id == announcement_id)).first()


def _audience_counts(conn):
    counts = []
    for key, spec in AUDIENCES.items():
        recipients, skipped = _recipients(conn, [key])
        counts.append({"key": key, "label": spec["label"], "count": len(recipients), "without_email": len(skipped)})
    return counts


def _sectors(conn):
    found = set()
    for spec in AUDIENCES.values():
        table = spec["table"]
        found.update(
            value.strip()
            for value in conn.execute(select(table.c.sector).where(spec["where"]).distinct()).scalars()
            if value and value.strip()
        )
    return sorted(found, key=str.lower)


def _require_mail():
    if not svc().mailer.enabled:
        return error("Email isn't set up on the server (MAIL_PROVIDER), so announcements can't be sent.", 409)
    return None


# ---------- routes ----------


@bp.get("")
@require_admin
def list_announcements():
    with svc().engine.connect() as conn:
        rows = conn.execute(select(announcements).order_by(announcements.c.created_at.desc(), announcements.c.id.desc())).all()
        items = [_serialize(row) for row in rows]
        audiences = _audience_counts(conn)
        sectors = _sectors(conn)
    return jsonify(
        items=items,
        audiences=audiences,
        sectors=sectors,
        mail_enabled=svc().mailer.enabled,
        test_email=current_app.config["ADMIN_NOTIFY_EMAIL"],
    )


@bp.post("/preview")
@require_admin
def preview():
    """The email as a startup will see it, and who will receive it. Nothing is sent."""
    body = json_body()
    clean, audiences, errors = _clean(body)
    # Let staff preview while they are still writing: only refuse what can't be rendered.
    for name in ("subject", "message", "audiences"):
        errors.pop(name, None)
    if errors:
        return validation_error(errors)
    with svc().engine.connect() as conn:
        recipients, skipped = _recipients(conn, audiences, clean["sector"])
    founder, startup = _sample_names(recipients)
    subject, html = _email(
        dict(clean, subject=clean["subject"] or "Subject", message=clean["message"] or "Your message appears here."),
        founder,
        startup,
    )
    return jsonify(subject=subject, html=html, recipients=recipients, skipped=skipped)


@bp.post("/test")
@require_admin
def send_test():
    """Send the announcement to one address (usually your own) to check it."""
    problem = _require_mail()
    if problem:
        return problem
    body = json_body()
    clean, audiences, errors = _clean(body)
    errors.pop("audiences", None)
    to = str(body.get("test_email") or "").strip()
    if not to or len(to) > 254 or not forms.EMAIL_RE.match(to):
        errors["test_email"] = "Enter the email address to send the test to."
    if errors:
        return validation_error(errors)
    with svc().engine.connect() as conn:
        recipients, _skipped = _recipients(conn, audiences, clean["sector"]) if audiences else ([], [])
    founder, startup = _sample_names(recipients)
    subject, html = _email(clean, founder, startup, subject_prefix=TEST_PREFIX)
    if svc().mailer.send_many([(to, subject, html)]):
        return error(f"The test email to {to} couldn't be sent. Check the server's email settings.", 502)
    return jsonify(ok=True, sent_to=to)


@bp.post("")
@require_admin
def send_announcement():
    problem = _require_mail()
    if problem:
        return problem
    body = json_body()
    clean, audiences, errors = _clean(body)
    if errors:
        return validation_error(errors)

    services = svc()
    now = db.utcnow()
    with services.engine.begin() as conn:
        recent = conn.execute(
            select(announcements.c.id).where(
                announcements.c.subject == clean["subject"],
                announcements.c.message == clean["message"],
                announcements.c.created_at >= now - DUPLICATE_WINDOW,
            )
        ).first()
        if recent:
            return error("This announcement was sent a few minutes ago. Check the history before sending it again.", 409)
        recipients, skipped = _recipients(conn, audiences, clean["sector"])
        if not recipients:
            return validation_error({"audiences": "No startups with an email address match this audience."})
        # Record first, so an interrupted send still shows up in the history.
        new_id = conn.execute(
            announcements.insert().values(
                **dict(clean, link_label=(clean["link_label"] or DEFAULT_LINK_LABEL) if clean["link_url"] else ""),
                audiences=",".join(audiences),
                recipients="\n".join(f"{r['email']}\t{r['startup_name']}" for r in recipients),
                recipient_count=len(recipients),
                sent_by=getattr(g, "staff_user", "") or "",
                created_at=now,
            )
        ).inserted_primary_key[0]

    messages = [(r["email"], *_email(clean, r["founder"], r["startup_name"])) for r in recipients]
    failed = services.mailer.send_many(messages)

    with services.engine.begin() as conn:
        conn.execute(
            update(announcements)
            .where(announcements.c.id == new_id)
            .values(emailed_count=len(recipients) - len(failed), failed="\n".join(failed))
        )
        item = _serialize(_get(conn, new_id))
    item["skipped"] = skipped
    return jsonify(item), 201


@bp.get("/<int:announcement_id>")
@require_admin
def get_announcement(announcement_id):
    with svc().engine.connect() as conn:
        row = _get(conn, announcement_id)
    if row is None:
        return error("Announcement not found.", 404)
    item = _serialize(row, with_recipients=True)
    clean = {name: getattr(row, name) for name in ("subject", "message", "event_date", "event_time", "venue", "link_url", "link_label")}
    item["subject_line"], item["html"] = _email(clean)
    return jsonify(item)


@bp.delete("/<int:announcement_id>")
@require_admin
def delete_announcement(announcement_id):
    """Remove an announcement from the history (the emails stay sent)."""
    with svc().engine.begin() as conn:
        if _get(conn, announcement_id) is None:
            return error("Announcement not found.", 404)
        conn.execute(delete(announcements).where(announcements.c.id == announcement_id))
    return jsonify(ok=True)
