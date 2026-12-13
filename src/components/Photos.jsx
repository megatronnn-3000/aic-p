import { Download, ImagePlus, Images, Maximize2, Trash2, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { api, downloadFile, fetchObjectUrl, openFile, upload } from "../lib/api";
import { formatDate } from "../lib/format";
import { MAX_FILE_MB, acceptFor } from "../lib/formSchemas";
import { useToast } from "../lib/toast-context";
import { ConfirmDialog } from "./Dialog";
import { FileField, TextField } from "./fields";
import { Button, Card, EmptyState } from "./ui";

const KINDS = ["image"];
const ACCEPTED = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Thumbnail that loads an authenticated image (files need the staff token). */
function PhotoThumb({ photo }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url;
    let cancelled = false;
    fetchObjectUrl(`/api/admin/files/${photo.id}?inline=1`)
      .then((objectUrl) => {
        url = objectUrl;
        if (!cancelled) setSrc(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.id]);

  if (src) return <img src={src} alt={photo.title || photo.original_name} loading="lazy" />;
  return (
    <span className="photo-grid__placeholder" aria-hidden="true">
      {failed ? "Couldn't load" : <Images />}
    </span>
  );
}

/** Photos staff keep for an application: events, demo days, visits. */
export function Photos({ ownerType, ownerId, photos, onChange }) {
  const toast = useToast();
  const [caption, setCaption] = useState("");
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    const found = {};
    if (!files.length) found.photos = "Choose at least one photo";
    else if (files.some((f) => !ACCEPTED.has(f.type))) found.photos = "Photos must be PNG, JPG or WebP images";
    else if (files.some((f) => f.size > MAX_FILE_MB * 1024 * 1024)) found.photos = `Each photo must be smaller than ${MAX_FILE_MB} MB`;
    setErrors(found);
    if (Object.keys(found).length) return;

    const data = new FormData();
    data.append("owner_type", ownerType);
    data.append("owner_id", String(ownerId));
    data.append("caption", caption.trim());
    files.forEach((file) => data.append("photos", file));

    setSaving(true);
    setProgress(0);
    try {
      const result = await upload("/api/admin/photos", data, { onProgress: setProgress });
      onChange([...photos, ...result.photos]);
      setCaption("");
      setFiles([]);
      toast.success(result.photos.length === 1 ? "Photo uploaded." : `${result.photos.length} photos uploaded.`);
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err.message);
    } finally {
      setSaving(false);
      setProgress(null);
    }
  };

  const run = async (photo, action) => {
    setBusyId(photo.id);
    try {
      await action();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card title="Photos" subtitle="Photos from events, demo days and visits — kept separate from their submitted documents." bodyClassName={null}>
      {photos.length === 0 ? (
        <EmptyState icon={Images} title="No photos yet">
          Upload photos below.
        </EmptyState>
      ) : (
        <ul className="photo-grid">
          {photos.map((photo) => (
            <li key={photo.id}>
              <button
                type="button"
                className="photo-grid__image"
                onClick={() => run(photo, () => openFile(`/api/admin/files/${photo.id}`))}
                disabled={busyId === photo.id}
              >
                <PhotoThumb photo={photo} />
                <span className="sr-only">Open {photo.title || photo.original_name}</span>
              </button>
              <div className="photo-grid__footer">
                <span className="photo-grid__text">
                  <span className="photo-grid__caption">{photo.title || photo.original_name}</span>
                  <span className="photo-grid__meta">Uploaded {formatDate(photo.uploaded_at)}</span>
                </span>
                <span className="photo-grid__actions">
                  <Button size="sm" variant="ghost" iconOnly icon={Maximize2} disabled={busyId === photo.id} onClick={() => run(photo, () => openFile(`/api/admin/files/${photo.id}`))}>
                    Open full size
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon={Download}
                    loading={busyId === photo.id}
                    onClick={() => run(photo, () => downloadFile(`/api/admin/files/${photo.id}`, photo.original_name))}
                  >
                    Download {photo.original_name}
                  </Button>
                  <Button size="sm" variant="danger-ghost" iconOnly icon={Trash2} onClick={() => setDeleting(photo)}>
                    Delete {photo.original_name}
                  </Button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="aic-docs__form" onSubmit={submit} noValidate>
        <h3 className="form-subheading">Upload photos</h3>
        <div className="form-grid">
          <TextField
            label="Caption"
            optional
            autoComplete="off"
            placeholder="e.g. Demo day, March 2026"
            maxLength={150}
            value={caption}
            onChange={(e) => {
              setCaption(e.target.value);
              if (errors.caption) setErrors((prev) => ({ ...prev, caption: undefined }));
            }}
            error={errors.caption}
            disabled={saving}
          />
          <FileField
            label="Photos"
            required
            multiple
            accept={acceptFor(KINDS)}
            hint={`PNG, JPG or WebP · up to ${MAX_FILE_MB} MB each · choose several at once`}
            files={files}
            onChange={(value) => {
              setFiles(value);
              if (errors.photos) setErrors((prev) => ({ ...prev, photos: undefined }));
            }}
            error={errors.photos}
            disabled={saving}
          />
        </div>
        <div className="aic-docs__submit">
          <span className="muted">{files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} selected` : ""}</span>
          <Button type="submit" variant="primary" icon={files.length ? Upload : ImagePlus} loading={saving}>
            {saving && progress !== null && progress < 100 ? `Uploading ${progress}%` : "Upload"}
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this photo?"
        description={deleting ? `“${deleting.title || deleting.original_name}” is removed from the portal.` : ""}
        confirmLabel="Delete photo"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/api/admin/files/${deleting.id}`, { method: "DELETE" });
            onChange(photos.filter((p) => p.id !== deleting.id));
            toast.success("Photo deleted.");
          } catch (err) {
            toast.error(err.message);
            throw err;
          }
        }}
      />
    </Card>
  );
}
