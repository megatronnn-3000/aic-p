from conftest import PDF, PNG, upload
from sqlalchemy import select

from aic import db


def _post(client, auth, path, data, method="post"):
    return getattr(client, method)(path, data=data, headers=auth, content_type="multipart/form-data")


def test_partner_with_logo_and_agreement(app, client, auth):
    created = _post(
        client,
        auth,
        "/api/admin/partners",
        {
            "company_name": "Acme Cloud",
            "industry": "Cloud computing",
            "website": "acme.example",
            "partnership_types": ["Technology & credits", "Mentorship"],
            "partner_since": "2025-04-01",
            "valid_until": "2028-03-31",
            "logo": upload(PNG, "acme.png"),
            "agreement": upload(PDF, "mou.pdf"),
        },
    )
    assert created.status_code == 201, created.json
    partner = created.json
    assert partner["status"] == "Active"  # default
    assert partner["website"] == "https://acme.example"
    assert partner["partnership_types"] == "Technology & credits, Mentorship"
    assert partner["files"]["logo"]["original_name"] == "acme.png"
    assert partner["files"]["agreement"]["original_name"] == "mou.pdf"

    # A new logo replaces the old one; the agreement is removed on request.
    updated = _post(
        client,
        auth,
        f"/api/admin/partners/{partner['id']}",
        {"company_name": "Acme Cloud", "status": "Inactive", "logo": upload(PNG, "acme-2024.png"), "remove_agreement": "1"},
        method="patch",
    )
    assert updated.status_code == 200, updated.json
    assert updated.json["status"] == "Inactive"
    assert set(updated.json["files"]) == {"logo"}
    assert updated.json["files"]["logo"]["original_name"] == "acme-2024.png"
    assert _partner_file_names(app) == ["acme-2024.png"]

    [listed] = client.get("/api/admin/partners", headers=auth).json
    assert listed["files"]["logo"]["id"] == updated.json["files"]["logo"]["id"]

    assert client.delete(f"/api/admin/partners/{partner['id']}", headers=auth).status_code == 200
    assert client.get("/api/admin/partners", headers=auth).json == []
    assert _partner_file_names(app) == []


def _partner_file_names(app):
    with app.extensions["aic"].engine.connect() as conn:
        rows = conn.execute(select(db.files.c.original_name).where(db.files.c.owner_type == "partner")).all()
    return [row.original_name for row in rows]


def test_partner_validation(client, auth):
    bad = _post(
        client,
        auth,
        "/api/admin/partners",
        {"company_name": "", "partnership_types": ["Bribery"], "status": "Maybe", "logo": upload(PDF, "logo.pdf")},
    )
    assert bad.status_code == 422
    assert set(bad.json["fields"]) == {"company_name", "partnership_types", "status", "logo"}

    dates = _post(client, auth, "/api/admin/partners", {"company_name": "X", "partner_since": "2026-01-01", "valid_until": "2025-01-01"})
    assert dates.status_code == 422 and set(dates.json["fields"]) == {"valid_until"}

    assert _post(client, auth, "/api/admin/partners", {"company_name": "Acme"}).status_code == 201
    duplicate = _post(client, auth, "/api/admin/partners", {"company_name": "ACME"})
    assert duplicate.status_code == 409 and "company_name" in duplicate.json["fields"]
    assert _post(client, auth, "/api/admin/partners/999", {"company_name": "Y"}, method="patch").status_code == 404


def test_bills_and_notesheets(client, auth):
    bill = _post(
        client,
        auth,
        "/api/admin/finance/bills",
        {"vendor": "Lab Supplies Co", "amount": "45,000", "bill_date": "2026-07-10", "head": "Equipment & lab", "attachment": upload()},
    )
    assert bill.status_code == 201, bill.json
    assert bill.json["status"] == "Pending" and bill.json["amount"] == "45000"
    assert bill.json["files"]["attachment"]["original_name"] == "file.pdf"

    paid = _post(
        client,
        auth,
        f"/api/admin/finance/bills/{bill.json['id']}",
        {"vendor": "Lab Supplies Co", "amount": "45000", "status": "Paid", "paid_on": "2026-08-01"},
        method="patch",
    )
    assert paid.json["status"] == "Paid"
    assert paid.json["files"]["attachment"]["original_name"] == "file.pdf"  # kept when not replaced

    sheet = _post(client, auth, "/api/admin/finance/notesheets", {"subject": "Demo day venue", "amount": "120000"})
    assert sheet.status_code == 201 and sheet.json["status"] == "Draft"

    assert [b["vendor"] for b in client.get("/api/admin/finance/bills", headers=auth).json] == ["Lab Supplies Co"]
    assert [n["subject"] for n in client.get("/api/admin/finance/notesheets", headers=auth).json] == ["Demo day venue"]

    assert client.delete(f"/api/admin/finance/notesheets/{sheet.json['id']}", headers=auth).status_code == 200
    assert client.delete(f"/api/admin/finance/notesheets/{sheet.json['id']}", headers=auth).status_code == 404


def test_finance_validation_and_counts(client, auth):
    bad = _post(client, auth, "/api/admin/finance/bills", {"vendor": "", "amount": "lots", "status": "Lost"})
    assert bad.status_code == 422 and set(bad.json["fields"]) == {"vendor", "amount", "status"}
    assert client.get("/api/admin/finance/invoices", headers=auth).status_code == 404

    _post(client, auth, "/api/admin/finance/bills", {"vendor": "A", "amount": "1"})
    _post(client, auth, "/api/admin/finance/bills", {"vendor": "B", "amount": "2", "status": "Paid"})
    _post(client, auth, "/api/admin/finance/notesheets", {"subject": "S", "status": "Submitted"})
    summary = client.get("/api/admin/dashboard", headers=auth).json
    assert summary["finance"] == {"bills_pending": 1, "notesheets_pending": 1}


def test_requires_login(client):
    assert client.get("/api/admin/partners").status_code == 401
    assert client.get("/api/admin/finance/bills").status_code == 401
    assert client.post("/api/admin/finance/notesheets", data={"subject": "S"}).status_code == 401
