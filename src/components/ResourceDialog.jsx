import { FileCheck2 } from "lucide-react";
import { useId, useState } from "react";
import { formatBytes, splitList } from "../lib/format";
import { acceptFor, hintFor, isVisible, validateField } from "../lib/formSchemas";
import { useFileObjectUrl } from "../lib/useFileObjectUrl";
import { Dialog } from "./Dialog";
import { FileField } from "./fields";
import { SchemaField } from "./SchemaField";
import { Alert, Button } from "./ui";

const isInput = (field) => field.name && field.type !== "file";

function startValues(fields, initial) {
  return Object.fromEntries(
    fields.filter(isInput).map((field) => [field.name, field.type === "checkboxes" ? splitList(initial?.[field.name]) : (initial?.[field.name] ?? "")]),
  );
}

function CurrentImage({ fileId, alt }) {
  const { src } = useFileObjectUrl(fileId);
  return <span className="current-file__preview">{src && <img src={src} alt={alt} />}</span>;
}

/** A file field that may already hold a file: shows it, with Remove, above the picker. */
function FileSlot({ field, current, file, removed, onFile, onRemove, error, disabled }) {
  return (
    <div className="form-grid__wide file-slot">
      {current && !file && (
        <div className="current-file">
          {field.preview ? <CurrentImage fileId={current.id} alt={`Current ${field.label.toLowerCase()}`} /> : <FileCheck2 aria-hidden="true" />}
          <span className="current-file__text">
            <span className="current-file__label">Current {field.label.toLowerCase()}</span>
            <span className="current-file__name">
              {current.original_name} <span className="muted">· {formatBytes(current.size)}</span>
            </span>
          </span>
          <label className="checkbox">
            <input type="checkbox" checked={removed} onChange={(e) => onRemove(e.target.checked)} disabled={disabled} />
            <span>Remove</span>
          </label>
        </div>
      )}
      <FileField
        label={current && !removed ? `Replace ${field.label.toLowerCase()}` : field.label}
        optional
        accept={acceptFor(field.kinds)}
        hint={field.help ? `${field.help} · ${hintFor(field.kinds)}` : hintFor(field.kinds)}
        file={file}
        onChange={onFile}
        error={error}
        disabled={disabled}
      />
    </div>
  );
}

/**
 * Add / edit dialog for a staff-managed list (partners, bills, notesheets,
 * directory profiles). `fields` use the schema format from lib/formSchemas.js,
 * plus `{ heading: "..." }` rows and file fields `{ type: "file", kinds, preview }`.
 *
 * `onSubmit({ values, files, remove })` saves; if it throws an ApiError the
 * field errors are shown. `derive(next, changedName)` can fill in related
 * fields (e.g. today's date when a bill is marked paid). `validate(values)`
 * adds cross-field checks.
 */
export function ResourceDialog({ title, description, submitLabel, fields, initial, currentFiles = {}, intro, derive, validate, onSubmit, onClose }) {
  const formId = useId();
  const [values, setValues] = useState(() => startValues(fields, initial));
  const [files, setFiles] = useState({});
  const [removed, setRemoved] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const clearError = (name) => errors[name] && setErrors((prev) => ({ ...prev, [name]: undefined }));
  const set = (name, value) => {
    setValues((prev) => {
      const next = { ...prev, [name]: value };
      return derive ? derive(next, name) : next;
    });
    clearError(name);
  };

  const submit = async (event) => {
    event.preventDefault();
    const found = {};
    fields.forEach((field) => {
      if (!field.name || !isVisible(field, values)) return;
      const message = field.type === "file" ? files[field.name] && validateField(field, files[field.name], values) : validateField(field, values[field.name], values);
      if (message) found[field.name] = message;
    });
    Object.assign(found, validate?.(values) || {});
    Object.keys(found).forEach((key) => found[key] || delete found[key]);
    setErrors(found);
    if (Object.keys(found).length) {
      setTimeout(() => document.getElementById(formId)?.querySelector('[aria-invalid="true"]')?.focus(), 0);
      return;
    }

    // Fields hidden by `showIf` are saved blank so stale values don't linger.
    const payload = Object.fromEntries(
      fields.filter(isInput).map((field) => [field.name, isVisible(field, values) ? values[field.name] : field.type === "checkboxes" ? [] : ""]),
    );
    setSaving(true);
    setFormError("");
    try {
      await onSubmit({
        values: payload,
        files: Object.fromEntries(Object.entries(files).filter(([, file]) => file)),
        remove: Object.keys(removed).filter((name) => removed[name] && !files[name]),
      });
    } catch (err) {
      setErrors(err.fields || {});
      setFormError(err.message);
      setSaving(false);
    }
  };

  const firstInput = fields.find(isInput)?.name;
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      busy={saving}
      title={title}
      description={description}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="stack">
        {intro}
        <div className="form-grid">
          {fields.map((field, index) => {
            if (field.heading) {
              return (
                <h3 key={`heading-${index}`} className="form-subheading form-grid__wide resource-form__heading">
                  {field.heading}
                </h3>
              );
            }
            if (!isVisible(field, values)) return null;
            if (field.type === "file") {
              return (
                <FileSlot
                  key={field.name}
                  field={field}
                  current={currentFiles[field.name]}
                  file={files[field.name] || null}
                  removed={Boolean(removed[field.name])}
                  onFile={(file) => {
                    setFiles((prev) => ({ ...prev, [field.name]: file }));
                    clearError(field.name);
                  }}
                  onRemove={(checked) => setRemoved((prev) => ({ ...prev, [field.name]: checked }))}
                  error={errors[field.name]}
                  disabled={saving}
                />
              );
            }
            return (
              <SchemaField
                key={field.name}
                field={field}
                value={values[field.name]}
                values={values}
                onChange={(value) => set(field.name, value)}
                error={errors[field.name]}
                disabled={saving}
                autoFocus={field.name === firstInput}
              />
            );
          })}
        </div>
        {formError && <Alert tone="error">{formError}</Alert>}
      </form>
    </Dialog>
  );
}
