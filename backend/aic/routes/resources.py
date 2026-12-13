"""Staff-managed lists backed by one table each: corporate partners, bills and
notesheets.

Columns come from a field spec in ``forms.py``. Single-file fields (a logo, a
signed agreement, a scanned bill) are kept in the shared ``files`` table under
the resource's ``owner`` type; uploading a new file replaces the old one and
``remove_<field>=1`` clears it.
"""
from dataclasses import dataclass, field
from typing import Callable, Optional

from flask import jsonify, request
from sqlalchemy import delete, func, insert, select, update

from .. import db, forms, storage
from .common import error, max_file_bytes, svc, validation_error


@dataclass(frozen=True)
class Resource:
    owner: str  # files.owner_type
    table: object
    fields: list
    files: list
    label: str  # e.g. "Bill", used in messages
    defaults: dict = field(default_factory=dict)  # stored when the field is left blank
    unique: Optional[str] = None  # a column that must be unique (case-insensitive)
    check: Optional[Callable[[dict], dict]] = None  # extra rules: clean data -> {field: message}


def _attached(conn, resource, ids):
    """``{row_id: {field: file}}`` for the given rows."""
    if not ids:
        return {}
    f = db.files
    rows = conn.execute(
        select(f.c.id, f.c.owner_id, f.c.field, f.c.original_name, f.c.content_type, f.c.size)
        .where(f.c.owner_type == resource.owner, f.c.owner_id.in_(ids))
        .order_by(f.c.id)
    ).all()
    out = {}
    for row in rows:
        out.setdefault(row.owner_id, {})[row.field] = {
            "id": row.id,
            "original_name": row.original_name,
            "content_type": row.content_type,
            "size": row.size,
        }
    return out


def _serialize(conn, resource, rows):
    files = _attached(conn, resource, [row.id for row in rows])
    return [dict(db.serialize(row), files=files.get(row.id, {})) for row in rows]


def list_items(resource):
    t = resource.table
    with svc().engine.connect() as conn:
        rows = conn.execute(select(t).order_by(t.c.id.desc())).all()
        items = _serialize(conn, resource, rows)
    return jsonify(items)


def _duplicate(conn, resource, value, exclude_id):
    column = resource.table.c[resource.unique]
    query = select(resource.table.c.id).where(func.lower(column) == value.lower())
    if exclude_id is not None:
        query = query.where(resource.table.c.id != exclude_id)
    return conn.execute(query).first() is not None


def save_item(resource, item_id=None):
    clean, errors = forms.validate(resource.fields, request.form)
    for name, value in resource.defaults.items():
        if not clean.get(name):
            clean[name] = value
    if resource.check and not errors:
        errors.update(resource.check(clean))
    uploads, file_errors = storage.collect_uploads(request.files, resource.files, clean, max_file_bytes(), require=False)
    errors.update(file_errors)
    if errors:
        return validation_error(errors)

    services = svc()
    t = resource.table
    written = []
    try:
        with services.engine.begin() as conn:
            if resource.unique and _duplicate(conn, resource, clean[resource.unique], item_id):
                label = next(f.label for f in resource.fields if f.name == resource.unique)
                return error(
                    f"{clean[resource.unique]} is already listed.",
                    409,
                    fields={resource.unique: f"Another {resource.label.lower()} has this {label.lower()}"},
                )
            now = db.utcnow()
            if item_id is None:
                item_id = conn.execute(insert(t).values(**clean, created_at=now, updated_at=now)).inserted_primary_key[0]
                status = 201
            else:
                result = conn.execute(update(t).where(t.c.id == item_id).values(**clean, updated_at=now))
                if result.rowcount == 0:
                    return error(f"{resource.label} not found.", 404)
                status = 200
                replaced = {upload["field"] for upload in uploads} | {
                    spec.name for spec in resource.files if request.form.get(f"remove_{spec.name}") == "1"
                }
                if replaced:
                    storage.delete_owner_files(conn, services.storage, resource.owner, item_id, fields=replaced)
            storage.save_uploads(conn, services.storage, resource.owner, item_id, uploads, written)
            row = conn.execute(select(t).where(t.c.id == item_id)).first()
            item = _serialize(conn, resource, [row])[0]
    except Exception:
        storage.discard_keys(services.storage, written)
        raise
    return jsonify(item), status


def delete_item(resource, item_id):
    services = svc()
    t = resource.table
    with services.engine.begin() as conn:
        if conn.execute(select(t.c.id).where(t.c.id == item_id)).first() is None:
            return error(f"{resource.label} not found.", 404)
        storage.delete_owner_files(conn, services.storage, resource.owner, item_id)
        conn.execute(delete(t).where(t.c.id == item_id))
    return jsonify(ok=True)
