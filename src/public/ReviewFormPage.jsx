import { CircleCheckBig, FileText, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { FileField } from "../components/fields";
import { SchemaField } from "../components/SchemaField";
import { Alert, Button, ErrorState, LoadingBlock } from "../components/ui";
import { api, upload } from "../lib/api";
import { acceptFor, hintFor, validateField } from "../lib/formSchemas";
import { formatBytes, formatDateTime } from "../lib/format";
import { REVIEW_FORM_SECTIONS } from "../lib/reviews";

const ATTACHMENT_KINDS = ["pdf", "image", "word", "excel", "powerpoint"];

/** Turn a review field into a SchemaField definition. */
function schemaField(field, stageOptions) {
  switch (field.type) {
    case "amount":
      return { ...field, type: "text", inputMode: "decimal" };
    case "multi":
      return { ...field, type: "checkboxes", wide: true };
    case "rating":
      return { ...field, type: "radio", options: ["1", "2", "3", "4", "5"], inline: true, wide: true };
    case "select":
      return { ...field, options: stageOptions, placeholder: "Select…" };
    case "textarea":
      return { ...field, maxLength: 4000, rows: 4, wide: true };
    default:
      return field;
  }
}

/**
 * The form a startup opens from its monthly-review email. No sign-in: the
 * signed link identifies the startup and the month.
 */
export function ReviewFormPage() {
  const { token } = useParams();
  const [state, setState] = useState({ status: "loading" });
  const [values, setValues] = useState({});
  const [attachments, setAttachments] = useState([]);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(0);
  const [problem, setProblem] = useState("");
  const [sent, setSent] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/review/${encodeURIComponent(token)}`, { auth: false, signal: controller.signal })
      .then((form) => {
        setState({ status: "ready", form });
        setValues({ ...form.values, help_areas: form.values.help_areas ? form.values.help_areas.split(", ") : [] });
      })
      .catch((error) => {
        if (error.name !== "AbortError") setState({ status: "error", error });
      });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (state.form) document.title = `${state.form.period_label} update · ${state.form.startup_name} · AIC MUJ`;
  }, [state.form]);

  if (state.status === "loading") return <LoadingBlock label="Loading your update form…" />;
  if (state.status === "error") {
    return (
      <div className="container review-public">
        <ErrorState error={state.error} title={state.error.status === 404 ? "This link isn't valid" : "The form couldn't be loaded"} />
      </div>
    );
  }

  const { form } = state;
  const sections = REVIEW_FORM_SECTIONS.map((section) => ({
    ...section,
    fields: section.fields.map((field) => (field.type === "file" ? field : schemaField(field, form.stage_options))),
  }));
  const files = sent?.files || form.files;

  const set = (name, value) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }));
  };

  const submit = async (event) => {
    event.preventDefault();
    const found = {};
    REVIEW_FORM_SECTIONS.flatMap((s) => s.fields)
      .filter((f) => f.type !== "file")
      .forEach((field) => {
        const message = validateField(field, values[field.name], values);
        if (message) found[field.name] = message;
      });
    setErrors(found);
    if (Object.keys(found).length) {
      setProblem("Please correct the highlighted fields.");
      document.getElementById(`f-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    const data = new FormData();
    Object.entries(values).forEach(([name, value]) => {
      if (Array.isArray(value)) value.forEach((item) => data.append(name, item));
      else data.append(name, value ?? "");
    });
    attachments.forEach((file) => data.append("attachments", file));
    setSending(true);
    setProblem("");
    setProgress(0);
    try {
      const result = await upload(`/api/review/${encodeURIComponent(token)}`, data, { auth: false, onProgress: setProgress });
      setSent(result);
      setAttachments([]);
      window.scrollTo({ top: 0 });
    } catch (error) {
      setErrors(error.fields || {});
      setProblem(error.message);
    } finally {
      setSending(false);
    }
  };

  const header = (
    <header className="review-public__header">
      <p className="page-header__eyebrow">{form.program} · Monthly review</p>
      <h1 className="review-public__title">
        {form.startup_name}: {form.period_label} update
      </h1>
      <p className="review-public__intro">
        Tell AIC MUJ how {form.period_label} went. It takes about ten minutes. You can come back to this link to make changes until our team has
        reviewed your update.
      </p>
    </header>
  );

  if (form.locked) {
    return (
      <div className="container review-public">
        {header}
        <Alert title="This update has been reviewed">
          AIC has already reviewed your {form.period_label} update, so it can no longer be changed. Contact the AIC MUJ team if something needs
          correcting.
        </Alert>
      </div>
    );
  }

  return (
    <div className="container review-public">
      {header}

      {sent ? (
        <Alert tone="success" title="Thank you, your update has been sent">
          AIC MUJ has received {form.startup_name}'s {form.period_label} update. You can still change it below until our team reviews it.
        </Alert>
      ) : (
        form.submitted_at && (
          <Alert title="You've already sent this update">
            Sent {formatDateTime(form.submitted_at)}. Change anything below and send it again; the latest version is what we review.
          </Alert>
        )
      )}

      {form.previous && (
        <div className="card card__body review-public__previous">
          <h2 className="review-public__section-title">Your goals for {form.previous.period_label}</h2>
          <p className="prewrap">{form.previous.goals}</p>
          <p className="muted">Tell us how these went in “Highlights” and “Challenges” below.</p>
        </div>
      )}

      <form className="card review-public__form" onSubmit={submit} noValidate>
        {sections.map((section) => (
          <fieldset key={section.title} className="review-public__section" disabled={sending}>
            <legend className="review-public__section-title">{section.title}</legend>
            {section.description && <p className="muted review-public__section-description">{section.description}</p>}
            <div className="form-grid">
              {section.fields.map((field) =>
                field.type === "file" ? (
                  <div key={field.name} className="form-grid__wide">
                    {files.length > 0 && (
                      <ul className="review-public__files">
                        {files.map((file, i) => (
                          <li key={`${file.original_name}-${i}`}>
                            <FileText aria-hidden="true" />
                            {file.original_name} <span className="muted">· {formatBytes(file.size)} · sent</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <FileField
                      label={files.length ? "Add more attachments" : field.label}
                      optional
                      multiple
                      accept={acceptFor(ATTACHMENT_KINDS)}
                      hint={`${field.help} ${hintFor(ATTACHMENT_KINDS)}`}
                      files={attachments}
                      onChange={setAttachments}
                      error={errors.attachments}
                      disabled={sending}
                    />
                    {attachments.length > 0 && (
                      <ul className="review-public__files">
                        {attachments.map((file, i) => (
                          <li key={`${file.name}-${i}`}>
                            <FileText aria-hidden="true" />
                            {file.name} <span className="muted">· {formatBytes(file.size)}</span>
                            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))}>
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <SchemaField
                    key={field.name}
                    field={field}
                    value={values[field.name]}
                    values={values}
                    error={errors[field.name]}
                    disabled={sending}
                    onChange={(value) => set(field.name, value)}
                  />
                ),
              )}
            </div>
          </fieldset>
        ))}

        <div className="review-public__footer">
          {problem && (
            <Alert tone="error" title="Your update wasn't sent">
              {problem}
            </Alert>
          )}
          <Button type="submit" variant="primary" icon={sent ? CircleCheckBig : Send} loading={sending}>
            {sending && progress > 0 && progress < 100 ? `Sending… ${progress}%` : sent || form.submitted_at ? "Send changes" : "Send update"}
          </Button>
        </div>
      </form>
    </div>
  );
}
