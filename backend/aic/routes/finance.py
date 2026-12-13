"""Finance: vendor bills and notesheets (internal approval requests for
spending). The two lists are independent of each other."""
from flask import Blueprint

from .. import db, forms
from ..auth import require_admin
from . import resources

bp = Blueprint("finance", __name__, url_prefix="/api/admin/finance")

KINDS = {
    "bills": resources.Resource(
        owner="bill",
        table=db.bills,
        fields=forms.BILL_FIELDS,
        files=forms.FINANCE_FILES,
        label="Bill",
        defaults={"status": "Pending"},
    ),
    "notesheets": resources.Resource(
        owner="notesheet",
        table=db.notesheets,
        fields=forms.NOTESHEET_FIELDS,
        files=forms.FINANCE_FILES,
        label="Notesheet",
        defaults={"status": "Draft"},
    ),
}

KIND = "<any(bills, notesheets):kind>"


@bp.get(f"/{KIND}")
@require_admin
def list_entries(kind):
    return resources.list_items(KINDS[kind])


@bp.post(f"/{KIND}")
@require_admin
def create_entry(kind):
    return resources.save_item(KINDS[kind])


@bp.patch(f"/{KIND}/<int:item_id>")
@require_admin
def update_entry(kind, item_id):
    return resources.save_item(KINDS[kind], item_id)


@bp.delete(f"/{KIND}/<int:item_id>")
@require_admin
def delete_entry(kind, item_id):
    return resources.delete_item(KINDS[kind], item_id)
