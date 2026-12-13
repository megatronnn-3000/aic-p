import re
from datetime import date

from conftest import PDF, pre_incubation_form, upload

THIS_MONTH = date.today().strftime("%Y-%m")


def _last_month():
    first = date.today().replace(day=1)
    return (date(first.year - 1, 12, 1) if first.month == 1 else first.replace(month=first.month - 1)).strftime("%Y-%m")


LAST_MONTH = _last_month()

UPDATE = {
    "submitted_by": "Asha Verma",
    "revenue": "1,20,000",
    "customers": "40",
    "team_size": "6",
    "funds_raised_total": "2500000",
    "runway_months": "9",
    "highlights": "Signed two campus pilots.",
    "next_goals": "Close the first paid contract.",
    "help_areas": ["Investor introductions", "Mentorship"],
    "help_needed": "An intro to a climate-focused angel.",
    "aic_rating": "4",
}


def _startup(client, auth, **overrides):
    body = {"startup_name": "SkyCrop", "email": "sky@example.com", "phone": "9876543210", "founder": "Ravi Kumar"}
    body.update(overrides)
    response = client.post("/api/admin/startups", data=body, headers=auth, content_type="multipart/form-data")
    assert response.status_code == 201, response.json
    return response.json["id"]


def _pre_in_program(client, auth, **overrides):
    response = client.post(
        "/api/apply/pre-incubation", data=pre_incubation_form(**overrides), content_type="multipart/form-data"
    )
    assert response.status_code == 201
    app_id = response.json["id"]
    patched = client.patch(f"/api/admin/preincubation/applications/{app_id}", json={"status": "Approved"}, headers=auth)
    assert patched.status_code == 200, patched.json
    return app_id


def _token(link):
    return re.search(r"/review/([^/?#\"<]+)", link).group(1)


def _submit(client, token, **overrides):
    data = dict(UPDATE, **overrides)
    return client.post(f"/api/review/{token}", data=data, content_type="multipart/form-data")


def test_startup_is_asked_answers_through_its_link_and_is_reviewed(client, auth, sent):
    startup_id = _startup(client, auth)
    response = client.post(
        f"/api/admin/startup/{startup_id}/reviews",
        json={"period": LAST_MONTH},
        headers={**auth, "Origin": "http://localhost:5173"},
    )
    assert response.status_code == 201, response.json
    review = response.json
    assert review["status"] == "Requested" and review["email_sent"] is True and "nonce" not in review
    assert review["link"].startswith("http://localhost:5173/review/")
    request_mail = sent[-1]
    assert request_mail["to"] == "sky@example.com" and review["link"] in request_mail["html"]

    again = client.post(f"/api/admin/startup/{startup_id}/reviews", json={"period": LAST_MONTH}, headers=auth)
    assert again.status_code == 409

    token = _token(review["link"])
    form = client.get(f"/api/review/{token}")
    assert form.status_code == 200
    assert form.json["startup_name"] == "SkyCrop" and form.json["values"]["submitted_by"] == "Ravi Kumar"
    assert "Scaling" in form.json["stage_options"] and form.json["locked"] is False

    missing = client.post(f"/api/review/{token}", data={"submitted_by": "Asha"}, content_type="multipart/form-data")
    assert missing.status_code == 422 and {"highlights", "next_goals"} <= set(missing.json["fields"])

    submitted = _submit(client, token, stage="Seed Stage", attachments=upload(PDF, "mis.pdf"))
    assert submitted.status_code == 200, submitted.json
    assert [f["original_name"] for f in submitted.json["files"]] == ["mis.pdf"]
    assert sent[-1]["to"] == "office@example.org" and "Investor introductions" in sent[-1]["html"]

    # The startup can still change its answers until AIC reviews it.
    assert _submit(client, token, revenue="150000", stage="Seed Stage").status_code == 200

    [item] = client.get(f"/api/admin/startup/{startup_id}/reviews", headers=auth).json["items"]
    assert item["status"] == "Submitted" and item["revenue"] == "150000"
    assert item["help_areas"] == "Investor introductions, Mentorship" and len(item["files"]) == 1
    assert client.get("/api/admin/dashboard", headers=auth).json["reviews"]["to_review"] == 1

    no_health = client.patch(f"/api/admin/reviews/{item['id']}", json={"status": "Reviewed"}, headers=auth)
    assert no_health.status_code == 422 and "health" in no_health.json["fields"]
    reviewed = client.patch(
        f"/api/admin/reviews/{item['id']}",
        json={"status": "Reviewed", "health": "On track", "review_notes": "Strong month.", "action_items": "Intro to angel"},
        headers=auth,
    )
    assert reviewed.status_code == 200 and reviewed.json["status"] == "Reviewed" and reviewed.json["reviewed_at"]

    # Reviewed updates are read-only for the startup until staff reopen them.
    assert client.get(f"/api/review/{token}").json["locked"] is True
    assert _submit(client, token).status_code == 409
    reopened = client.patch(f"/api/admin/reviews/{item['id']}", json={"status": "Submitted"}, headers=auth)
    assert reopened.json["status"] == "Submitted" and reopened.json["reviewed_at"] is None
    assert _submit(client, token).status_code == 200


def test_reviewing_needs_the_startups_update_first(client, auth):
    startup_id = _startup(client, auth)
    review = client.post(f"/api/admin/startup/{startup_id}/reviews", json={"period": THIS_MONTH}, headers=auth).json
    response = client.patch(f"/api/admin/reviews/{review['id']}", json={"status": "Reviewed", "health": "At risk"}, headers=auth)
    assert response.status_code == 409
    # Notes can still be kept while waiting.
    assert client.patch(f"/api/admin/reviews/{review['id']}", json={"review_notes": "Call on Friday"}, headers=auth).status_code == 200


def test_periods_are_checked(client, auth):
    startup_id = _startup(client, auth)
    url = f"/api/admin/startup/{startup_id}/reviews"
    assert client.post(url, json={"period": "2026-13"}, headers=auth).status_code == 422
    assert client.post(url, json={"period": "2999-01"}, headers=auth).status_code == 422
    assert client.post("/api/admin/startup/999/reviews", json={"period": THIS_MONTH}, headers=auth).status_code == 404
    assert client.post(f"/api/admin/internship/{startup_id}/reviews", json={"period": THIS_MONTH}, headers=auth).status_code == 404


def test_links_cannot_be_forged_or_reused_after_deletion(client, auth):
    startup_id = _startup(client, auth)
    review = client.post(f"/api/admin/startup/{startup_id}/reviews", json={"period": THIS_MONTH}, headers=auth).json
    token = _token(review["link"])
    assert client.get(f"/api/review/{token}x").status_code == 404
    assert client.get("/api/review/not-a-token").status_code == 404
    assert client.delete(f"/api/admin/reviews/{review['id']}", headers=auth).status_code == 200
    assert client.get(f"/api/review/{token}").status_code == 404


def test_month_overview_bulk_requests_and_reminders(client, auth, sent):
    active = _startup(client, auth, startup_name="Alpha")
    _startup(client, auth, startup_name="Graduated Co", email="grad@example.com", stage="Scaling")
    pre_id = _pre_in_program(client, auth, email="pre@example.com", startup_name="Beta")
    inactive = _pre_in_program(client, auth, email="idle@example.com", startup_name="Idle")
    client.patch(f"/api/admin/preincubation/applications/{inactive}", json={"is_active": False}, headers=auth)

    overview = client.get(f"/api/admin/reviews?period={LAST_MONTH}", headers=auth).json
    assert [(i["startup_name"], i["review"]) for i in overview["items"]] == [("Alpha", None), ("Beta", None)]

    sent.clear()
    bulk = client.post("/api/admin/reviews/request", json={"period": LAST_MONTH}, headers=auth).json
    assert bulk["created"] == 2 and bulk["emailed"] == 2
    assert sorted(m["to"] for m in sent) == ["pre@example.com", "sky@example.com"]
    assert client.post("/api/admin/reviews/request", json={"period": LAST_MONTH}, headers=auth).json["created"] == 0

    items = {i["startup_name"]: i for i in client.get(f"/api/admin/reviews?period={LAST_MONTH}", headers=auth).json["items"]}
    assert _submit(client, _token(items["Beta"]["review"]["link"])).status_code == 200

    sent.clear()
    reminded = client.post("/api/admin/reviews/remind", json={"period": LAST_MONTH}, headers=auth).json
    assert reminded["reminded"] == 1 and [m["to"] for m in sent] == ["sky@example.com"]
    assert "Reminder" in sent[0]["subject"]

    alpha_review = client.get(f"/api/admin/startup/{active}/reviews", headers=auth).json["items"][0]
    assert alpha_review["reminder_count"] == 1
    one = client.post(f"/api/admin/reviews/{alpha_review['id']}/remind", headers=auth)
    assert one.status_code == 200 and one.json["reminder_count"] == 2
    beta_review = client.get(f"/api/admin/preincubation/{pre_id}/reviews", headers=auth).json["items"][0]
    assert client.post(f"/api/admin/reviews/{beta_review['id']}/remind", headers=auth).status_code == 409


def test_previous_goals_are_shown_and_figures_copy_to_the_profile(client, auth):
    pre_id = _pre_in_program(client, auth)
    first = client.post(f"/api/admin/preincubation/{pre_id}/reviews", json={"period": LAST_MONTH}, headers=auth).json
    assert _submit(client, _token(first["link"]), next_goals="Launch the beta.", stage="MVP").status_code == 200
    second = client.post(f"/api/admin/preincubation/{pre_id}/reviews", json={"period": THIS_MONTH}, headers=auth).json
    form = client.get(f"/api/review/{_token(second['link'])}").json
    assert form["previous"]["goals"] == "Launch the beta." and form["values"]["stage"] == "Prototype"
    assert "Scaling" not in form["stage_options"]
    bad_stage = _submit(client, _token(second["link"]), stage="Scaling")
    assert bad_stage.status_code == 422 and "stage" in bad_stage.json["fields"]

    unknown = client.post(f"/api/admin/reviews/{first['id']}/apply", json={"fields": ["revenue"]}, headers=auth)
    assert unknown.status_code == 400  # pre-incubation profiles have no revenue field
    applied = client.post(f"/api/admin/reviews/{first['id']}/apply", json={"fields": ["team_size", "stage"]}, headers=auth)
    assert applied.status_code == 200 and applied.json["profile"] == {"team_size": "6", "stage": "MVP"}
    record = client.get(f"/api/admin/preincubation/applications/{pre_id}", headers=auth).json
    assert (record["full_time_employees"], record["startup_stage"]) == ("6", "MVP")


def test_deleting_a_startup_removes_its_reviews(client, auth):
    startup_id = _startup(client, auth)
    review = client.post(f"/api/admin/startup/{startup_id}/reviews", json={"period": THIS_MONTH}, headers=auth).json
    assert _submit(client, _token(review["link"]), attachments=upload(PDF, "mis.pdf")).status_code == 200
    assert client.delete(f"/api/admin/startups/{startup_id}", headers=auth).status_code == 200
    assert client.get(f"/api/review/{_token(review['link'])}").status_code == 404
    assert client.get(f"/api/admin/reviews?period={THIS_MONTH}", headers=auth).json["items"] == []


def test_review_endpoints_need_staff_sign_in(client):
    assert client.get(f"/api/admin/reviews?period={THIS_MONTH}").status_code == 401
    assert client.post("/api/admin/reviews/request", json={"period": THIS_MONTH}).status_code == 401
