"""Corporate partners: companies AIC MUJ has partnered with, with their logo
and signed agreement."""
from flask import Blueprint

from .. import db, forms
from ..auth import require_admin
from . import resources

bp = Blueprint("partners", __name__, url_prefix="/api/admin/partners")


def _check(clean):
    since, until = clean.get("partner_since"), clean.get("valid_until")
    if since and until and until < since:  # ISO dates compare as strings
        return {"valid_until": "Agreement valid until can't be before the partner-since date"}
    return {}


PARTNERS = resources.Resource(
    owner="partner",
    table=db.corporate_partners,
    fields=forms.PARTNER_FIELDS,
    files=forms.PARTNER_FILES,
    label="Partner",
    defaults={"status": "Active"},
    unique="company_name",
    check=_check,
)


@bp.get("")
@require_admin
def list_partners():
    return resources.list_items(PARTNERS)


@bp.post("")
@require_admin
def create_partner():
    return resources.save_item(PARTNERS)


@bp.patch("/<int:partner_id>")
@require_admin
def update_partner(partner_id):
    return resources.save_item(PARTNERS, partner_id)


@bp.delete("/<int:partner_id>")
@require_admin
def delete_partner(partner_id):
    return resources.delete_item(PARTNERS, partner_id)
