import logging

from conftest import pre_incubation_form

from aic.mailer import Mailer

EVENT = {
    "subject": "Demo Day on 20 December",
    "message": "Join us for Demo Day.\nInvestors will be there.\n\nPlease confirm by Friday.",
    "event_date": "2026-12-20",
    "event_time": "10:00 AM – 1:00 PM",
    "venue": "AIC MUJ auditorium",
    "link_url": "forms.example.org/rsvp",
    "link_label": "RSVP",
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


def _program(client, auth):
    _startup(client, auth, sector="Agritech")
    _startup(client, auth, startup_name="VoltEdge", email="volt@example.com", founder="Meera Shah", sector="Energy")
    _startup(client, auth, startup_name="OldCo", email="old@example.com", founder="", stage="Scaling")
    # Same address as SkyCrop: only one copy goes out.
    _startup(client, auth, startup_name="SkyCrop Labs", email="SKY@example.com", sector="Agritech")


def test_announcement_is_emailed_to_each_startup_and_recorded(client, auth, sent):
    _program(client, auth)
    sent.clear()

    response = client.post("/api/admin/announcements", json={**EVENT, "audiences": ["incubation"]}, headers=auth)
    assert response.status_code == 201, response.json
    item = response.json
    assert item["recipient_count"] == 2 and item["emailed_count"] == 2 and item["failed"] == []
    assert item["audience_labels"] == ["Incubated startups"] and item["sent_by"] == "admin"
    assert item["link_url"] == "https://forms.example.org/rsvp" and item["link_label"] == "RSVP"

    assert sorted(mail["to"] for mail in sent) == ["sky@example.com", "volt@example.com"]
    volt = next(mail for mail in sent if mail["to"] == "volt@example.com")
    assert volt["subject"] == "Demo Day on 20 December"
    html = volt["html"]
    assert "Hello Meera Shah," in html and "Please confirm by Friday." in html
    assert "Sunday, 20 December 2026" in html and "AIC MUJ auditorium" in html
    assert "https://forms.example.org/rsvp" in html and ">RSVP<" in html

    history = client.get("/api/admin/announcements", headers=auth).json
    assert [entry["subject"] for entry in history["items"]] == ["Demo Day on 20 December"]
    assert "recipients" not in history["items"][0]
    counts = {a["key"]: a["count"] for a in history["audiences"]}
    assert counts == {"incubation": 2, "graduated": 1, "preincubation": 0}
    assert history["sectors"] == ["Agritech", "Energy"] and history["mail_enabled"] is True

    detail = client.get(f"/api/admin/announcements/{item['id']}", headers=auth).json
    assert {r["email"] for r in detail["recipients"]} == {"sky@example.com", "volt@example.com"}
    assert "Hello there," in detail["html"]

    again = client.post("/api/admin/announcements", json={**EVENT, "audiences": ["incubation"]}, headers=auth)
    assert again.status_code == 409

    assert client.delete(f"/api/admin/announcements/{item['id']}", headers=auth).json == {"ok": True}
    assert client.get(f"/api/admin/announcements/{item['id']}", headers=auth).status_code == 404


def test_audiences_and_sector_filter(client, auth, sent):
    _program(client, auth)
    _pre_in_program(client, auth)
    preview = client.post(
        "/api/admin/announcements/preview",
        json={**EVENT, "audiences": ["incubation", "graduated", "preincubation"], "sector": "agritech"},
        headers=auth,
    )
    assert preview.status_code == 200, preview.json
    assert [r["startup_name"] for r in preview.json["recipients"]] == ["SkyCrop"]

    everyone = client.post(
        "/api/admin/announcements/preview",
        json={"audiences": ["incubation", "graduated", "preincubation"]},
        headers=auth,
    ).json
    labels = {r["startup_name"]: r["audience_label"] for r in everyone["recipients"]}
    assert labels["OldCo"] == "Graduated startups" and "Pre-incubation startups" in labels.values()
    assert len(everyone["recipients"]) == 4
    assert "Your message appears here." in everyone["html"]  # previews work before the message is written
    assert sent == [] or all(mail["subject"] != "Subject" for mail in sent)  # preview never emails


def test_validation(client, auth):
    _program(client, auth)
    response = client.post("/api/admin/announcements", json={"subject": "", "audiences": []}, headers=auth)
    assert response.status_code == 422
    assert {"subject", "message", "audiences"} <= set(response.json["fields"])

    bad = client.post(
        "/api/admin/announcements",
        json={**EVENT, "audiences": ["everyone"], "event_date": "next week", "link_url": "javascript:alert(1)"},
        headers=auth,
    )
    assert {"audiences", "event_date", "link_url"} <= set(bad.json["fields"])

    nobody = client.post("/api/admin/announcements", json={**EVENT, "audiences": ["preincubation"]}, headers=auth)
    assert nobody.status_code == 422 and "audiences" in nobody.json["fields"]

    assert client.get("/api/admin/announcements").status_code == 401


def test_test_email_goes_only_to_the_given_address(client, auth, sent):
    _program(client, auth)
    sent.clear()
    response = client.post(
        "/api/admin/announcements/test",
        json={**EVENT, "audiences": ["incubation"], "test_email": "me@example.org"},
        headers=auth,
    )
    assert response.status_code == 200, response.json
    assert [mail["to"] for mail in sent] == ["me@example.org"]
    assert sent[0]["subject"] == "[Test] Demo Day on 20 December"
    assert client.get("/api/admin/announcements", headers=auth).json["items"] == []

    missing = client.post("/api/admin/announcements/test", json={**EVENT}, headers=auth)
    assert missing.status_code == 422 and "test_email" in missing.json["fields"]


def test_sending_needs_email_configured(make_app):
    app = make_app(MAIL_PROVIDER="")
    client = app.test_client()
    token = client.post("/api/auth/login", json={"username": "admin", "password": "correct-horse-battery"}).json["token"]
    auth = {"Authorization": f"Bearer {token}"}
    _startup(client, auth)
    response = client.post("/api/admin/announcements", json={**EVENT, "audiences": ["incubation"]}, headers=auth)
    assert response.status_code == 409
    assert client.get("/api/admin/announcements", headers=auth).json["mail_enabled"] is False


def _mailer(provider):
    config = {
        "MAIL_PROVIDER": provider,
        "MAIL_ASYNC": False,
        "MAIL_FROM": "aic@example.org",
        "MAIL_FROM_NAME": "AIC",
        "RESEND_API_KEY": "key",
        "BREVO_API_KEY": "key",
    }
    return Mailer(config, logging.getLogger("test"))


def test_resend_sends_in_batches_of_100(monkeypatch):
    mailer = _mailer("resend")
    calls = []

    def fake_post(url, headers, payload):
        calls.append((url, len(payload)))
        if len(calls) == 2:
            raise RuntimeError("HTTP 500")

    monkeypatch.setattr(mailer, "_post_json", fake_post)
    messages = [(f"s{i}@example.com", "Hi", "<p>Hi</p>") for i in range(150)]
    failed = mailer.send_many(messages)
    assert calls == [("https://api.resend.com/emails/batch", 100), ("https://api.resend.com/emails/batch", 50)]
    assert failed == [f"s{i}@example.com" for i in range(100, 150)]


def test_brevo_reports_individual_failures(monkeypatch):
    mailer = _mailer("brevo")

    def fake_post(url, headers, payload):
        if payload["to"][0]["email"] == "bad@example.com":
            raise RuntimeError("HTTP 400")

    monkeypatch.setattr(mailer, "_post_json", fake_post)
    messages = [(to, "Hi", "<p>Hi</p>") for to in ("a@example.com", "bad@example.com", "c@example.com")]
    assert mailer.send_many(messages) == ["bad@example.com"]
