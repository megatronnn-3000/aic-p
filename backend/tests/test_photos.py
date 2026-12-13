import io
import zipfile

from conftest import PDF, PNG, incubation_form, pre_incubation_form, upload


def _submit(client, slug, form):
    response = client.post(f"/api/apply/{slug}", data=form, content_type="multipart/form-data")
    assert response.status_code == 201, response.json
    return response.json["id"]


def _upload(client, auth, owner_type, owner_id, files=None, caption=""):
    data = {
        "owner_type": owner_type,
        "owner_id": str(owner_id),
        "caption": caption,
        "photos": files if files is not None else [upload(PNG, "demo-day.png")],
    }
    return client.post("/api/admin/photos", data=data, headers=auth, content_type="multipart/form-data")


def test_photos_are_kept_apart_from_submitted_documents(client, auth):
    app_id = _submit(client, "pre-incubation", pre_incubation_form())

    response = _upload(client, auth, "preincubation", app_id, [upload(PNG, "stage.png"), upload(PNG, "team.png")], "Demo day")
    assert response.status_code == 201, response.json
    photos = response.json["photos"]
    assert [p["original_name"] for p in photos] == ["stage.png", "team.png"]
    assert all(p["source"] == "photo" and p["title"] == "Demo day" for p in photos)

    detail = client.get(f"/api/admin/preincubation/applications/{app_id}", headers=auth).json
    assert [p["original_name"] for p in detail["photos"]] == ["stage.png", "team.png"]
    assert all(f["source"] == "applicant" for f in detail["files"]) and detail["aic_documents"] == []

    archive = client.get(f"/api/admin/preincubation/applications/{app_id}/documents.zip", headers=auth)
    assert not any("stage.png" in name for name in zipfile.ZipFile(io.BytesIO(archive.data)).namelist())

    image = client.get(f"/api/admin/files/{photos[0]['id']}?inline=1", headers=auth)
    assert image.status_code == 200 and image.data == PNG and image.mimetype == "image/png"

    assert client.delete(f"/api/admin/files/{photos[0]['id']}", headers=auth).status_code == 200
    detail = client.get(f"/api/admin/preincubation/applications/{app_id}", headers=auth).json
    assert [p["original_name"] for p in detail["photos"]] == ["team.png"]


def test_incubation_photos_and_caption_is_optional(client, auth):
    app_id = _submit(client, "incubation", incubation_form())
    response = _upload(client, auth, "incubation", app_id)
    assert response.status_code == 201, response.json
    assert response.json["photos"][0]["title"] is None

    detail = client.get(f"/api/admin/incubation/applications/{app_id}", headers=auth).json
    assert len(detail["photos"]) == 1


def test_deleting_the_application_removes_its_photos(client, auth):
    app_id = _submit(client, "pre-incubation", pre_incubation_form())
    photo_id = _upload(client, auth, "preincubation", app_id).json["photos"][0]["id"]
    assert client.delete(f"/api/admin/preincubation/applications/{app_id}", headers=auth).status_code == 200
    assert client.get(f"/api/admin/files/{photo_id}", headers=auth).status_code == 404


def test_validation(client, auth):
    app_id = _submit(client, "pre-incubation", pre_incubation_form())

    missing = _upload(client, auth, "preincubation", app_id, files=[])
    assert missing.status_code == 422 and "photos" in missing.json["fields"]

    not_an_image = _upload(client, auth, "preincubation", app_id, [upload(PDF, "deck.pdf")])
    assert not_an_image.status_code == 422

    long_caption = _upload(client, auth, "preincubation", app_id, caption="x" * 151)
    assert long_caption.status_code == 422 and "caption" in long_caption.json["fields"]

    # Photos belong to pre-incubation and incubation applications only.
    assert _upload(client, auth, "internship", 1).status_code == 404
    assert _upload(client, auth, "preincubation", 9999).status_code == 404
    assert client.post("/api/admin/photos", data={}).status_code == 401
