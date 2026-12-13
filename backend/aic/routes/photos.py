"""Photos staff keep for a pre-incubation or incubation application (events,
demo days, visits). Stored like other files with files.source = "photo", so they
are kept apart from what the applicant submitted and left out of "Download all"."""
from flask import Blueprint, jsonify, request
from sqlalchemy import select

from .. import db, storage
from ..auth import require_admin
from ..forms import FileField
from .common import error, max_file_bytes, svc, validation_error

bp = Blueprint("photos", __name__, url_prefix="/api/admin/photos")

OWNERS = {
    "preincubation": db.preincubation_applications,
    "incubation": db.incubation_applications,
}

PHOTOS = FileField("photos", "Photos", ["image"], required=True, multiple=True)
CAPTION_MAX = 150


@bp.post("")
@require_admin
def upload_photos():
    form = request.form
    owner_type = form.get("owner_type", "")
    owner_id = form.get("owner_id", "")
    if owner_type not in OWNERS or not owner_id.isdigit():
        return error("Unknown record.", 404)
    owner_id = int(owner_id)

    caption = " ".join(form.get("caption", "").split())
    errors = {}
    if len(caption) > CAPTION_MAX:
        errors["caption"] = f"Caption must be {CAPTION_MAX} characters or fewer"
    uploads, file_errors = storage.collect_uploads(request.files, [PHOTOS], {}, max_file_bytes())
    errors.update(file_errors)
    if errors:
        return validation_error(errors)

    services = svc()
    table = OWNERS[owner_type]
    written = []
    try:
        with services.engine.begin() as conn:
            if conn.execute(select(table.c.id).where(table.c.id == owner_id)).first() is None:
                return error("Record not found.", 404)
            saved = storage.save_uploads(
                conn, services.storage, owner_type, owner_id, uploads, written,
                source=db.FILE_SOURCE_PHOTO, title=caption or None,
            )
            ids = [item["id"] for item in saved]
            rows = conn.execute(select(db.files).where(db.files.c.id.in_(ids)).order_by(db.files.c.id)).all()
    except Exception:
        storage.discard_keys(services.storage, written)
        raise
    return jsonify(photos=[storage.file_info(row) for row in rows]), 201
