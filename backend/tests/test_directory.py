from conftest import pre_incubation_form


def _submit_pre(client, **overrides):
    response = client.post("/api/apply/pre-incubation", data=pre_incubation_form(**overrides), content_type="multipart/form-data")
    assert response.status_code == 201
    return response.json["id"]


def _startup(client, auth, name="SkyCrop"):
    response = client.post(
        "/api/admin/startups",
        data={"startup_name": name, "email": "team@skycrop.example", "phone": "9876543210"},
        headers=auth,
        content_type="multipart/form-data",
    )
    assert response.status_code == 201, response.json
    return response.json["id"]


def test_mentor_profile_lists_the_startups_it_mentors(client, auth):
    pre_id = _submit_pre(client)
    startup_id = _startup(client, auth)
    created = client.post(
        "/api/admin/directory/mentors",
        json={"name": "Dr. Rao", "organisation": "Acme Ventures", "expertise": "Go-to-market", "linkedin": "linkedin.com/in/rao"},
        headers=auth,
    )
    assert created.status_code == 201, created.json
    assert created.json["listed"] is True and created.json["startups"] == []
    assert created.json["linkedin"] == "https://linkedin.com/in/rao"

    # Assigning the mentor on startup pages (name matched case-insensitively) links them.
    client.post(f"/api/admin/preincubation/{pre_id}/mentors", json={"mentor_name": "dr. rao"}, headers=auth)
    client.post(f"/api/admin/startup/{startup_id}/mentors", json={"mentor_name": "Dr. Rao", "status": "Completed"}, headers=auth)

    [entry] = client.get("/api/admin/directory/mentors", headers=auth).json
    assert entry["organisation"] == "Acme Ventures"
    linked = {(s["owner_type"], s["startup_name"], s["status"]) for s in entry["startups"]}
    assert linked == {("preincubation", "GreenLoop", "Active"), ("startup", "SkyCrop", "Completed")}


def test_people_assigned_without_a_profile_are_listed_and_can_be_added(client, auth):
    pre_id = _submit_pre(client)
    client.post(
        f"/api/admin/preincubation/{pre_id}/investors",
        json={"investor_name": "Seed Fund", "investor_type": "Venture capital", "amount": "500000", "contact_email": "hi@seed.example"},
        headers=auth,
    )
    [entry] = client.get("/api/admin/directory/investors", headers=auth).json
    assert entry["id"] is None and entry["listed"] is False
    assert (entry["name"], entry["investor_type"], entry["email"]) == ("Seed Fund", "Venture capital", "hi@seed.example")
    assert entry["startups"][0]["amount"] == "500000"

    added = client.post("/api/admin/directory/investors", json={"name": "Seed Fund", "ticket_size": "₹5L–₹25L"}, headers=auth)
    assert added.status_code == 201
    assert added.json["listed"] is True and len(added.json["startups"]) == 1
    assert len(client.get("/api/admin/directory/investors", headers=auth).json) == 1

    # Deleting the profile keeps the investment; the investor is listed from the startup page again.
    assert client.delete(f"/api/admin/directory/investors/{added.json['id']}", headers=auth).status_code == 200
    [entry] = client.get("/api/admin/directory/investors", headers=auth).json
    assert entry["listed"] is False and len(entry["startups"]) == 1


def test_names_are_unique_and_renaming_updates_startup_pages(client, auth):
    pre_id = _submit_pre(client)
    first = client.post("/api/admin/directory/mentors", json={"name": "Meera Iyer"}, headers=auth).json
    assert client.post("/api/admin/directory/mentors", json={"name": "meera iyer"}, headers=auth).status_code == 409
    other = client.post("/api/admin/directory/mentors", json={"name": "Arjun"}, headers=auth).json
    assert client.patch(f"/api/admin/directory/mentors/{other['id']}", json={"name": "MEERA IYER"}, headers=auth).status_code == 409

    client.post(f"/api/admin/preincubation/{pre_id}/mentors", json={"mentor_name": "Meera Iyer"}, headers=auth)
    renamed = client.patch(f"/api/admin/directory/mentors/{first['id']}", json={"name": "Dr. Meera Iyer"}, headers=auth)
    assert renamed.status_code == 200
    assert renamed.json["renamed"] == 1 and len(renamed.json["startups"]) == 1
    detail = client.get(f"/api/admin/preincubation/applications/{pre_id}", headers=auth).json
    assert [m["mentor_name"] for m in detail["mentors"]] == ["Dr. Meera Iyer"]


def test_rename_refuses_to_assign_the_same_mentor_twice(client, auth):
    pre_id = _submit_pre(client)
    profile = client.post("/api/admin/directory/mentors", json={"name": "A. Mentor"}, headers=auth).json
    client.post(f"/api/admin/preincubation/{pre_id}/mentors", json={"mentor_name": "A. Mentor"}, headers=auth)
    client.post(f"/api/admin/preincubation/{pre_id}/mentors", json={"mentor_name": "B. Mentor"}, headers=auth)
    response = client.patch(f"/api/admin/directory/mentors/{profile['id']}", json={"name": "B. Mentor"}, headers=auth)
    assert response.status_code == 409


def test_profile_validation_and_auth(client, auth):
    bad = client.post("/api/admin/directory/investors", json={"name": "", "investor_type": "Uncle", "email": "nope"}, headers=auth)
    assert bad.status_code == 422 and set(bad.json["fields"]) == {"name", "investor_type", "email"}
    assert client.patch("/api/admin/directory/mentors/999", json={"name": "X"}, headers=auth).status_code == 404
    assert client.delete("/api/admin/directory/mentors/999", headers=auth).status_code == 404
    assert client.get("/api/admin/directory/partners", headers=auth).status_code == 404
    assert client.get("/api/admin/directory/mentors").status_code == 401
