"""Mentor and investor directory.

Staff keep a profile for each mentor and investor. Startups (pre-incubated
applications and incubated startups) link to them by name through the existing
assignment tables, so the directory also lists anyone assigned on a startup
page who has no profile yet (``listed: false``), with details taken from their
newest assignment. Renaming a profile renames its assignments too.
"""
from dataclasses import dataclass

from flask import Blueprint, jsonify
from sqlalchemy import delete, func, insert, select, update

from .. import db, forms
from ..auth import require_admin
from .common import error, json_body, svc, validation_error

bp = Blueprint("directory", __name__, url_prefix="/api/admin/directory")


@dataclass(frozen=True)
class Kind:
    profiles: object
    fields: list
    links: object  # startup assignment table
    link_name: str  # its name column
    label: str
    from_link: dict  # profile field -> assignment field, for people without a profile
    link_fields: tuple  # assignment details returned with each linked startup
    one_per_startup: bool  # a startup can't have the same person twice


KINDS = {
    "mentors": Kind(
        profiles=db.mentor_profiles,
        fields=forms.MENTOR_PROFILE_FIELDS,
        links=db.startup_mentors,
        link_name="mentor_name",
        label="Mentor",
        from_link={"expertise": "expertise", "organisation": "organisation", "email": "email", "phone": "phone"},
        link_fields=("status", "assigned_on"),
        one_per_startup=True,
    ),
    "investors": Kind(
        profiles=db.investor_profiles,
        fields=forms.INVESTOR_PROFILE_FIELDS,
        links=db.startup_investments,
        link_name="investor_name",
        label="Investor",
        from_link={"investor_type": "investor_type", "email": "contact_email"},
        link_fields=("amount", "instrument", "invested_on"),
        one_per_startup=False,
    ),
}

KIND = "<any(mentors, investors):kind_name>"

STARTUPS = {"preincubation": db.preincubation_applications, "startup": db.incubated_startups}


def _key(name):
    return (name or "").strip().lower()


def _startup_names(conn, links):
    wanted = {}
    for link in links:
        wanted.setdefault(link.owner_type, set()).add(link.owner_id)
    names = {}
    for owner_type, ids in wanted.items():
        table = STARTUPS.get(owner_type)
        if table is None:
            continue
        for row in conn.execute(select(table.c.id, table.c.startup_name).where(table.c.id.in_(ids))):
            names[(owner_type, row.id)] = row.startup_name
    return names


def _entries(conn, kind):
    profiles = conn.execute(select(kind.profiles)).all()
    links = conn.execute(select(kind.links).order_by(kind.links.c.updated_at.desc(), kind.links.c.id.desc())).all()
    names = _startup_names(conn, links)

    grouped = {}
    for link in links:
        if (link.owner_type, link.owner_id) in names:  # skip links to startups that no longer exist
            grouped.setdefault(_key(getattr(link, kind.link_name)), []).append(link)

    def entry(base, group, listed):
        base["listed"] = listed
        base["startups"] = [
            {
                "link_id": link.id,
                "owner_type": link.owner_type,
                "owner_id": link.owner_id,
                "startup_name": names[(link.owner_type, link.owner_id)],
                **{name: getattr(link, name) for name in kind.link_fields},
            }
            for link in group
        ]
        return base

    out = [entry(db.serialize(profile), grouped.pop(_key(profile.name), []), True) for profile in profiles]
    for group in grouped.values():
        base = {"id": None, **{f.name: "" for f in kind.fields}, "name": getattr(group[0], kind.link_name)}
        for profile_field, link_field in kind.from_link.items():
            base[profile_field] = next((getattr(link, link_field) for link in group if getattr(link, link_field)), "")
        out.append(entry(base, group, False))
    out.sort(key=lambda item: item["name"].lower())
    return out


def _entry_for(conn, kind, name):
    key = _key(name)
    return next(item for item in _entries(conn, kind) if _key(item["name"]) == key)


def _name_taken(conn, kind, name, exclude_id=None):
    t = kind.profiles
    query = select(t.c.id).where(func.lower(t.c.name) == name.lower())
    if exclude_id is not None:
        query = query.where(t.c.id != exclude_id)
    return conn.execute(query).first() is not None


def _taken_error(name):
    return error(f"{name} is already in the directory.", 409, fields={"name": "Someone with this name is already in the directory"})


@bp.get(f"/{KIND}")
@require_admin
def list_directory(kind_name):
    kind = KINDS[kind_name]
    with svc().engine.connect() as conn:
        entries = _entries(conn, kind)
    return jsonify(entries)


@bp.post(f"/{KIND}")
@require_admin
def create_profile(kind_name):
    kind = KINDS[kind_name]
    clean, errors = forms.validate(kind.fields, json_body())
    if errors:
        return validation_error(errors)
    with svc().engine.begin() as conn:
        if _name_taken(conn, kind, clean["name"]):
            return _taken_error(clean["name"])
        now = db.utcnow()
        conn.execute(insert(kind.profiles).values(**clean, created_at=now, updated_at=now))
        entry = _entry_for(conn, kind, clean["name"])
    return jsonify(entry), 201


@bp.patch(f"/{KIND}/<int:profile_id>")
@require_admin
def update_profile(kind_name, profile_id):
    kind = KINDS[kind_name]
    clean, errors = forms.validate(kind.fields, json_body())
    if errors:
        return validation_error(errors)
    t, links = kind.profiles, kind.links
    link_name = links.c[kind.link_name]
    with svc().engine.begin() as conn:
        current = conn.execute(select(t).where(t.c.id == profile_id)).first()
        if current is None:
            return error(f"{kind.label} not found.", 404)
        if _name_taken(conn, kind, clean["name"], exclude_id=profile_id):
            return _taken_error(clean["name"])

        renamed = 0
        if clean["name"] != current.name:
            # Keep the startup pages in step with the directory.
            old = func.lower(link_name) == current.name.lower()
            if kind.one_per_startup and _key(clean["name"]) != _key(current.name):
                owners = select(links.c.owner_type, links.c.owner_id)
                clash = set(conn.execute(owners.where(old)).all()) & set(
                    conn.execute(owners.where(func.lower(link_name) == clean["name"].lower())).all()
                )
                if clash:
                    return error(
                        f"{current.name} and {clean['name']} are both assigned to the same startup. "
                        f"Remove one of them from that startup first.",
                        409,
                    )
            renamed = conn.execute(update(links).where(old).values({kind.link_name: clean["name"]})).rowcount

        conn.execute(update(t).where(t.c.id == profile_id).values(**clean, updated_at=db.utcnow()))
        entry = _entry_for(conn, kind, clean["name"])
    return jsonify(dict(entry, renamed=renamed))


@bp.delete(f"/{KIND}/<int:profile_id>")
@require_admin
def delete_profile(kind_name, profile_id):
    """Removes the profile only; the person stays assigned on startup pages."""
    kind = KINDS[kind_name]
    with svc().engine.begin() as conn:
        result = conn.execute(delete(kind.profiles).where(kind.profiles.c.id == profile_id))
    if result.rowcount == 0:
        return error(f"{kind.label} not found.", 404)
    return jsonify(ok=True)
