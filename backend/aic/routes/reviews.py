"""Monthly reviews.

Each month AIC asks every startup in a program (approved pre-incubation
applications and incubated startups) how the month went. The startup answers
through an emailed link that needs no login; staff then review the update,
rate the startup's health and can copy the reported figures into its profile.

A review moves Requested -> Submitted (the startup sent its update; it can keep
editing) -> Reviewed (AIC reviewed it; the link becomes read-only until staff
reopen it).
"""
import calendar
import hmac
import re
import secrets
from datetime import date

from flask import Blueprint, current_app, jsonify, request
from itsdangerous import BadSignature, URLSafeSerializer
from sqlalchemy import and_, delete, false, select, update

from .. import db, forms, notifications, storage
from ..auth import require_admin
from .common import client_key, error, json_body, max_file_bytes, svc, validation_error

bp = Blueprint("reviews", __name__, url_prefix="/api")

FILE_OWNER = "review"
TOKEN_SALT = "aic-monthly-review"
PERIOD_RE = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
GRADUATED_STAGE = forms.OPTIONS["graduatedStartupStage"]
REQUESTED, SUBMITTED, REVIEWED = forms.OPTIONS["reviewStatuses"]

pre, inc, reviews = db.preincubation_applications, db.incubated_startups, db.monthly_reviews

OWNERS = {
    "preincubation": {
        "table": pre,
        "name": pre.c.startup_name,
        "founder": pre.c.founder_name,
        "program": "Pre-incubation",
        # In the program now: approved and not marked inactive.
        "active": and_(pre.c.status == "Approved", pre.c.is_active.is_not(false())),
    },
    "startup": {
        "table": inc,
        "name": inc.c.startup_name,
        "founder": inc.c.founder,
        "program": "Incubation",
        "active": inc.c.stage != GRADUATED_STAGE,
    },
}

# Review figure -> profile column, for "Apply to profile".
PROFILE_FIELDS = {
    "preincubation": {"team_size": "full_time_employees", "stage": "startup_stage"},
    "startup": {"team_size": "employees", "revenue": "revenue", "funds_raised_total": "investment_raised", "stage": "stage"},
}

UPDATE_NAMES = [f.name for f in forms.REVIEW_UPDATE_FIELDS] + ["stage"]
STAFF_NAMES = [f.name for f in forms.REVIEW_STAFF_FIELDS]


# ---------- helpers ----------


def period_label(period):
    year, month = period.split("-")
    return f"{calendar.month_name[int(month)]} {year}"


def _clean_period(value):
    """Return (period, error). Reviews are for the current month or earlier."""
    value = (value or "").strip()
    if not PERIOD_RE.match(value):
        return None, "Choose a month."
    if value > date.today().strftime("%Y-%m"):
        return None, "You can't ask for an update on a month that hasn't started."
    return value, None


def _serializer():
    return URLSafeSerializer(current_app.config["SECRET_KEY"], salt=TOKEN_SALT)


def _token(row):
    return _serializer().dumps([row.id, row.nonce])


def _portal_url():
    """Where the startup's link points: PORTAL_URL, else the site staff are using."""
    configured = current_app.config.get("PORTAL_URL")
    if configured:
        return configured
    origin = (request.headers.get("Origin") or "").rstrip("/")
    allowed = current_app.config["CORS_ORIGINS"]
    pattern = current_app.config["CORS_ORIGIN_REGEX"]
    if origin and (origin in allowed or (pattern and re.fullmatch(pattern, origin))):
        return origin
    return request.host_url.rstrip("/")


def _link(row):
    return f"{_portal_url()}/review/{_token(row)}"


def _owner(conn, owner_type, owner_id):
    table = OWNERS[owner_type]["table"]
    return conn.execute(select(table).where(table.c.id == owner_id)).first()


def _owner_names(owner_type, owner):
    founder = owner.founder_name if owner_type == "preincubation" else owner.founder
    return owner.startup_name, founder


def _admin_item(conn, row, with_files=True):
    item = db.serialize(row)
    item.pop("nonce", None)
    item["period_label"] = period_label(row.period)
    item["link"] = _link(row)
    if with_files:
        item["files"] = storage.list_files(conn, FILE_OWNER, row.id)
    return item


def _get_review(conn, review_id):
    return conn.execute(select(reviews).where(reviews.c.id == review_id)).first()


def _send_request(owner_type, owner, row, reminder=False):
    services = svc()
    startup, founder = _owner_names(owner_type, owner)
    notifications.review_requested(
        services.mailer, owner.email, founder, startup, period_label(row.period), _link(row), reminder=reminder
    )
    return services.mailer.enabled and bool(owner.email)


def _create(conn, owner_type, owner, period):
    now = db.utcnow()
    new_id = conn.execute(
        reviews.insert().values(
            owner_type=owner_type,
            owner_id=owner.id,
            period=period,
            status=REQUESTED,
            nonce=secrets.token_urlsafe(16),
            sent_to=owner.email or "",
            requested_at=now,
            updated_at=now,
        )
    ).inserted_primary_key[0]
    return _get_review(conn, new_id)


def delete_owner_reviews(conn, storage_backend, owner_type, owner_id):
    """Remove a startup's reviews and their attachments (when the startup is deleted)."""
    ids = conn.execute(
        select(reviews.c.id).where(reviews.c.owner_type == owner_type, reviews.c.owner_id == owner_id)
    ).scalars().all()
    for review_id in ids:
        storage.delete_owner_files(conn, storage_backend, FILE_OWNER, review_id)
    conn.execute(delete(reviews).where(reviews.c.owner_type == owner_type, reviews.c.owner_id == owner_id))


# ---------- staff: one startup ----------

OWNER_ROUTE = "/admin/<any(preincubation, startup):owner_type>/<int:owner_id>/reviews"


@bp.get(OWNER_ROUTE)
@require_admin
def list_for_startup(owner_type, owner_id):
    with svc().engine.connect() as conn:
        owner = _owner(conn, owner_type, owner_id)
        if owner is None:
            return error("Startup not found.", 404)
        rows = conn.execute(
            select(reviews)
            .where(reviews.c.owner_type == owner_type, reviews.c.owner_id == owner_id)
            .order_by(reviews.c.period.desc())
        ).all()
        items = [_admin_item(conn, row) for row in rows]
    profile = {field: getattr(owner, column) for field, column in PROFILE_FIELDS[owner_type].items()}
    return jsonify(items=items, profile=profile, email=owner.email, mail_enabled=svc().mailer.enabled)


@bp.post(OWNER_ROUTE)
@require_admin
def request_for_startup(owner_type, owner_id):
    period, problem = _clean_period(json_body().get("period"))
    if problem:
        return validation_error({"period": problem})
    with svc().engine.begin() as conn:
        owner = _owner(conn, owner_type, owner_id)
        if owner is None:
            return error("Startup not found.", 404)
        exists = conn.execute(
            select(reviews.c.id).where(
                reviews.c.owner_type == owner_type, reviews.c.owner_id == owner_id, reviews.c.period == period
            )
        ).first()
        if exists:
            return error(f"An update for {period_label(period)} has already been requested.", 409)
        row = _create(conn, owner_type, owner, period)
        item = _admin_item(conn, row)
    item["email_sent"] = _send_request(owner_type, owner, row)
    return jsonify(item), 201


# ---------- staff: the whole program for one month ----------


@bp.get("/admin/reviews")
@require_admin
def list_for_month():
    period, problem = _clean_period(request.args.get("period") or date.today().strftime("%Y-%m"))
    if problem:
        return error(problem)
    items = []
    with svc().engine.connect() as conn:
        by_owner = {
            (row.owner_type, row.owner_id): row
            for row in conn.execute(select(reviews).where(reviews.c.period == period)).all()
        }
        for owner_type, spec in OWNERS.items():
            table = spec["table"]
            requested_ids = [owner_id for kind, owner_id in by_owner if kind == owner_type]
            # Startups in the program now, plus any that were asked this month and have since left.
            condition = spec["active"]
            if requested_ids:
                condition = condition | table.c.id.in_(requested_ids)
            for owner in conn.execute(select(table).where(condition).order_by(spec["name"])).all():
                startup, founder = _owner_names(owner_type, owner)
                review = by_owner.get((owner_type, owner.id))
                items.append(
                    {
                        "owner_type": owner_type,
                        "owner_id": owner.id,
                        "startup_name": startup,
                        "founder": founder,
                        "email": owner.email,
                        "program": spec["program"],
                        "review": _admin_item(conn, review, with_files=False) if review else None,
                    }
                )
    items.sort(key=lambda item: item["startup_name"].lower())
    return jsonify(period=period, period_label=period_label(period), items=items, mail_enabled=svc().mailer.enabled)


@bp.post("/admin/reviews/request")
@require_admin
def request_all():
    """Ask every startup in a program that hasn't been asked for this month yet."""
    period, problem = _clean_period(json_body().get("period"))
    if problem:
        return validation_error({"period": problem})
    created = []
    with svc().engine.begin() as conn:
        for owner_type, spec in OWNERS.items():
            table = spec["table"]
            asked = select(reviews.c.owner_id).where(reviews.c.owner_type == owner_type, reviews.c.period == period)
            for owner in conn.execute(select(table).where(spec["active"], table.c.id.not_in(asked))).all():
                created.append((owner_type, owner, _create(conn, owner_type, owner, period)))
    emailed = sum(1 for owner_type, owner, row in created if _send_request(owner_type, owner, row))
    return jsonify(created=len(created), emailed=emailed, mail_enabled=svc().mailer.enabled)


@bp.post("/admin/reviews/remind")
@require_admin
def remind_all():
    """Remind every startup that hasn't sent its update for this month."""
    period, problem = _clean_period(json_body().get("period"))
    if problem:
        return validation_error({"period": problem})
    pending = []
    with svc().engine.begin() as conn:
        for row in conn.execute(select(reviews).where(reviews.c.period == period, reviews.c.status == REQUESTED)).all():
            owner = _owner(conn, row.owner_type, row.owner_id)
            if owner is None:
                continue
            conn.execute(
                update(reviews)
                .where(reviews.c.id == row.id)
                .values(reminded_at=db.utcnow(), reminder_count=row.reminder_count + 1, sent_to=owner.email or "")
            )
            pending.append((row.owner_type, owner, row))
    emailed = sum(1 for owner_type, owner, row in pending if _send_request(owner_type, owner, row, reminder=True))
    return jsonify(reminded=len(pending), emailed=emailed, mail_enabled=svc().mailer.enabled)


# ---------- staff: one review ----------


@bp.post("/admin/reviews/<int:review_id>/remind")
@require_admin
def remind_one(review_id):
    with svc().engine.begin() as conn:
        row = _get_review(conn, review_id)
        if row is None:
            return error("Review not found.", 404)
        if row.status != REQUESTED:
            return error("The startup has already sent this update.", 409)
        owner = _owner(conn, row.owner_type, row.owner_id)
        if owner is None:
            return error("Startup not found.", 404)
        conn.execute(
            update(reviews)
            .where(reviews.c.id == review_id)
            .values(reminded_at=db.utcnow(), reminder_count=row.reminder_count + 1, sent_to=owner.email or "")
        )
        row = _get_review(conn, review_id)
        item = _admin_item(conn, row)
    item["email_sent"] = _send_request(row.owner_type, owner, row, reminder=True)
    return jsonify(item)


@bp.patch("/admin/reviews/<int:review_id>")
@require_admin
def save_review(review_id):
    """Save AIC's review. ``status`` "Reviewed" completes it; "Submitted" reopens it."""
    body = json_body()
    clean, errors = forms.validate(forms.REVIEW_STAFF_FIELDS, body, partial=True)
    if errors:
        return validation_error(errors)
    status = body.get("status")
    if status not in (None, SUBMITTED, REVIEWED):
        return validation_error({"status": "Unknown status."})
    with svc().engine.begin() as conn:
        row = _get_review(conn, review_id)
        if row is None:
            return error("Review not found.", 404)
        values = dict(clean, updated_at=db.utcnow())
        if status == REVIEWED:
            if row.status == REQUESTED:
                return error("The startup hasn't sent its update yet.", 409)
            if not (clean.get("health") or row.health):
                return validation_error({"health": "Choose the startup's health before completing the review."})
            if row.status != REVIEWED:
                values["reviewed_at"] = db.utcnow()
            values["status"] = REVIEWED
        elif status == SUBMITTED and row.status == REVIEWED:
            values.update(status=SUBMITTED, reviewed_at=None)
        conn.execute(update(reviews).where(reviews.c.id == review_id).values(**values))
        item = _admin_item(conn, _get_review(conn, review_id))
    return jsonify(item)


@bp.delete("/admin/reviews/<int:review_id>")
@require_admin
def delete_review(review_id):
    services = svc()
    with services.engine.begin() as conn:
        if _get_review(conn, review_id) is None:
            return error("Review not found.", 404)
        storage.delete_owner_files(conn, services.storage, FILE_OWNER, review_id)
        conn.execute(delete(reviews).where(reviews.c.id == review_id))
    return jsonify(ok=True)


@bp.post("/admin/reviews/<int:review_id>/apply")
@require_admin
def apply_to_profile(review_id):
    """Copy chosen figures from the update into the startup's profile."""
    chosen = json_body().get("fields")
    if not isinstance(chosen, list) or not chosen:
        return error("Choose at least one figure to copy.")
    with svc().engine.begin() as conn:
        row = _get_review(conn, review_id)
        if row is None:
            return error("Review not found.", 404)
        if row.status == REQUESTED:
            return error("The startup hasn't sent its update yet.", 409)
        mapping = PROFILE_FIELDS[row.owner_type]
        unknown = [name for name in chosen if name not in mapping]
        if unknown:
            return error(f"{unknown[0]} can't be copied to this startup's profile.")
        values = {mapping[name]: getattr(row, name) for name in chosen if getattr(row, name)}
        if not values:
            return error("The update has no figures to copy.")
        table = OWNERS[row.owner_type]["table"]
        conn.execute(update(table).where(table.c.id == row.owner_id).values(**values, updated_at=db.utcnow()))
        owner = _owner(conn, row.owner_type, row.owner_id)
    profile = {field: getattr(owner, column) for field, column in mapping.items()}
    return jsonify(profile=profile, applied=[name for name in chosen if mapping[name] in values])


# ---------- public: the startup's link ----------


def _from_token(conn, token):
    try:
        review_id, nonce = _serializer().loads(token)
    except (BadSignature, ValueError, TypeError):
        return None
    if not isinstance(review_id, int) or not isinstance(nonce, str):
        return None
    row = _get_review(conn, review_id)
    if row is None or not hmac.compare_digest(row.nonce, nonce):
        return None
    return row


def _previous_goals(conn, row):
    previous = conn.execute(
        select(reviews.c.period, reviews.c.next_goals)
        .where(
            reviews.c.owner_type == row.owner_type,
            reviews.c.owner_id == row.owner_id,
            reviews.c.period < row.period,
            reviews.c.status != REQUESTED,
        )
        .order_by(reviews.c.period.desc())
        .limit(1)
    ).first()
    if previous is None or not previous.next_goals:
        return None
    return {"period_label": period_label(previous.period), "goals": previous.next_goals}


@bp.get("/review/<token>")
def public_form(token):
    with svc().engine.connect() as conn:
        row = _from_token(conn, token)
        owner = row and _owner(conn, row.owner_type, row.owner_id)
        if owner is None:
            return error("This link isn't valid. Ask AIC MUJ to send you a new one.", 404)
        startup, founder = _owner_names(row.owner_type, owner)
        files = [{"original_name": f["original_name"], "size": f["size"]} for f in storage.list_files(conn, FILE_OWNER, row.id)]
        previous = _previous_goals(conn, row)
    values = {name: getattr(row, name) for name in UPDATE_NAMES}
    if row.status == REQUESTED:
        # Start from what the profile already says.
        current_stage = owner.startup_stage if row.owner_type == "preincubation" else owner.stage
        values.update(submitted_by=founder or "", stage=current_stage or "")
    return jsonify(
        startup_name=startup,
        program=OWNERS[row.owner_type]["program"],
        period=row.period,
        period_label=period_label(row.period),
        status=row.status,
        locked=row.status == REVIEWED,
        submitted_at=db.serialize({"t": row.submitted_at})["t"],
        values=values,
        stage_options=forms.REVIEW_STAGE_CHOICES[row.owner_type],
        files=files,
        previous=previous,
    )


@bp.post("/review/<token>")
def public_submit(token):
    services = svc()
    limiter = services.submission_limiter
    if limiter.blocked(client_key()):
        return error("Too many submissions from your network in the last hour. Please try again later.", 429)

    with services.engine.connect() as conn:
        row = _from_token(conn, token)
    if row is None:
        return error("This link isn't valid. Ask AIC MUJ to send you a new one.", 404)
    if row.status == REVIEWED:
        return error("AIC has already reviewed this update, so it can no longer be changed.", 409)

    clean, errors = forms.validate(forms.REVIEW_UPDATE_FIELDS, request.form)
    stage = (request.form.get("stage") or "").strip()
    if stage and stage not in forms.REVIEW_STAGE_CHOICES[row.owner_type]:
        errors["stage"] = "Current stage must be one of the listed options"
    uploads, file_errors = storage.collect_uploads(request.files, forms.REVIEW_UPDATE_FILES, clean, max_file_bytes())
    errors.update(file_errors)
    if errors:
        return validation_error(errors)

    written = []
    now = db.utcnow()
    resubmitted = row.status == SUBMITTED
    try:
        with services.engine.begin() as conn:
            current = _get_review(conn, row.id)
            if current is None or current.status == REVIEWED:
                return error("AIC has already reviewed this update, so it can no longer be changed.", 409)
            conn.execute(
                update(reviews)
                .where(reviews.c.id == row.id)
                .values(
                    **clean,
                    stage=stage,
                    status=SUBMITTED,
                    submitted_at=current.submitted_at or now,
                    updated_at=now,
                )
            )
            storage.save_uploads(conn, services.storage, FILE_OWNER, row.id, uploads, written)
            owner = _owner(conn, row.owner_type, row.owner_id)
            files = [{"original_name": f["original_name"], "size": f["size"]} for f in storage.list_files(conn, FILE_OWNER, row.id)]
    except Exception:
        storage.discard_keys(services.storage, written)
        raise

    limiter.hit(client_key())
    startup = owner.startup_name if owner is not None else "A startup"
    notifications.admin_review_submitted(
        services.mailer,
        current_app.config["ADMIN_NOTIFY_EMAIL"],
        startup,
        period_label(row.period),
        clean["help_areas"],
        resubmitted=resubmitted,
    )
    return jsonify(ok=True, status=SUBMITTED, submitted_at=db.serialize({"t": now})["t"], files=files)
