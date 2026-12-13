import { Eye, Megaphone, MailCheck, Send, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { DataTable } from "../../components/DataTable";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { SelectField, TextAreaField, TextField } from "../../components/fields";
import { Alert, Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader } from "../../components/ui";
import { ApiError, api } from "../../lib/api";
import { formatDate, formatDateTime, plural } from "../../lib/format";
import { useToast } from "../../lib/toast-context";
import { useApi } from "../../lib/useApi";

const BLANK = {
  subject: "",
  message: "",
  event_date: "",
  event_time: "",
  venue: "",
  link_url: "",
  link_label: "",
  audiences: ["incubation"],
  sector: "",
};
const NO_RECIPIENTS = { recipients: [], skipped: [] };

/** The rendered email, isolated from the app's styles and scripts. */
function EmailFrame({ html, title }) {
  return <iframe className="announce-frame" title={title} srcDoc={html} sandbox="" />;
}

function RecipientList({ recipients }) {
  return (
    <ul className="announce-recipients">
      {recipients.map((r) => (
        <li key={r.email}>
          <span className="announce-recipients__name">{r.startup_name}</span>
          <span className="muted">{r.email}</span>
        </li>
      ))}
    </ul>
  );
}

export function AnnouncementsPage() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi("/api/admin/announcements");
  const [values, setValues] = useState(BLANK);
  const [errors, setErrors] = useState({});
  const [fetched, setFetched] = useState(null); // { key, recipients, skipped }
  const [preview, setPreview] = useState(null); // { subject, html } while the preview dialog is open
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [testing, setTesting] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const set = (name) => (e) => {
    setValues((v) => ({ ...v, [name]: e.target.value }));
    setErrors((errs) => ({ ...errs, [name]: undefined }));
  };
  const toggleAudience = (key) => {
    setValues((v) => ({ ...v, audiences: v.audiences.includes(key) ? v.audiences.filter((a) => a !== key) : [...v.audiences, key] }));
    setErrors((errs) => ({ ...errs, audiences: undefined }));
  };

  // Who will receive it: refreshed whenever the audience or sector changes.
  // `fetched` remembers which audience it was counted for, so a stale count is never shown.
  const audienceKey = `${values.audiences.join(",")}|${values.sector}`;
  useEffect(() => {
    const [keys, sector] = audienceKey.split("|");
    if (!keys) return undefined;
    const controller = new AbortController();
    api("/api/admin/announcements/preview", { method: "POST", json: { audiences: keys.split(","), sector }, signal: controller.signal })
      .then((result) => setFetched({ key: audienceKey, recipients: result.recipients, skipped: result.skipped }))
      .catch((err) => {
        if (err.name !== "AbortError") toast.error(err.message);
      });
    return () => controller.abort();
  }, [audienceKey, toast]);
  const audience = !values.audiences.length ? NO_RECIPIENTS : fetched?.key === audienceKey ? fetched : null;

  const fail = (err) => {
    if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
    toast.error(err.message);
  };

  const openPreview = async () => {
    setPreviewing(true);
    try {
      setPreview(await api("/api/admin/announcements/preview", { method: "POST", json: values }));
    } catch (err) {
      fail(err);
    } finally {
      setPreviewing(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await api("/api/admin/announcements/test", { method: "POST", json: { ...values, test_email: testEmail } });
      toast.success(`Test email sent to ${result.sent_to}.`);
      setTestOpen(false);
    } catch (err) {
      if (err.fields?.test_email) toast.error(err.fields.test_email);
      else {
        setTestOpen(false);
        fail(err);
      }
    } finally {
      setTesting(false);
    }
  };

  // Check the form before asking for confirmation, so the dialog only opens for a sendable message.
  const requestSend = () => {
    const missing = {};
    if (!values.subject.trim()) missing.subject = "Subject is required";
    if (!values.message.trim()) missing.message = "Message is required";
    if (!values.audiences.length) missing.audiences = "Choose who should receive this announcement.";
    else if (audience && !audience.recipients.length) missing.audiences = "No startups with an email address match this audience.";
    if (Object.keys(missing).length) {
      setErrors(missing);
      toast.error(Object.values(missing)[0]);
      return;
    }
    setConfirming(true);
  };

  const send = async () => {
    try {
      const result = await api("/api/admin/announcements", { method: "POST", json: values });
      if (result.failed.length) {
        toast.error(`Sent to ${result.emailed_count} of ${plural(result.recipient_count, "startup")}. ${plural(result.failed.length, "email")} couldn't be delivered.`);
      } else {
        toast.success(`Announcement sent to ${plural(result.emailed_count, "startup")}.`);
      }
      setValues(BLANK);
      setErrors({});
      reload();
    } catch (err) {
      fail(err);
      throw err;
    }
  };

  const openHistory = async (row) => {
    try {
      setViewing(await api(`/api/admin/announcements/${row.id}`));
    } catch (err) {
      toast.error(err.message);
    }
  };

  const removeHistory = async () => {
    try {
      await api(`/api/admin/announcements/${deleting.id}`, { method: "DELETE" });
      toast.success("Removed from the history.");
      reload();
    } catch (err) {
      toast.error(err.message);
      throw err;
    }
  };

  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <LoadingBlock />;

  const count = audience?.recipients.length ?? 0;
  const mailEnabled = data.mail_enabled;

  const columns = [
    {
      key: "subject",
      header: "Announcement",
      render: (row) => (
        <div>
          <button type="button" className="table__primary table-link link-reset" onClick={() => openHistory(row)}>
            {row.subject}
          </button>
          <div className="table__secondary">
            {row.audience_labels.join(", ")}
            {row.sector ? ` · ${row.sector}` : ""}
          </div>
        </div>
      ),
    },
    { key: "event_date", header: "Event date", className: "nowrap", render: (row) => (row.event_date ? formatDate(row.event_date) : <span className="muted">—</span>) },
    {
      key: "emailed_count",
      header: "Delivered",
      numeric: true,
      className: "nowrap tabular",
      render: (row) =>
        row.failed.length ? (
          <Badge tone="amber">
            {row.emailed_count} of {row.recipient_count}
          </Badge>
        ) : (
          `${row.emailed_count} of ${row.recipient_count}`
        ),
    },
    { key: "created_at", header: "Sent", className: "nowrap", render: (row) => formatDateTime(row.created_at) },
    { key: "sent_by", header: "By", render: (row) => row.sent_by || <span className="muted">—</span> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      sortable: false,
      render: (row) => (
        <span className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
          <Button size="sm" variant="ghost" iconOnly icon={Eye} onClick={() => openHistory(row)}>
            View {row.subject}
          </Button>
          <Button size="sm" variant="ghost" iconOnly icon={Trash2} onClick={() => setDeleting(row)}>
            Remove {row.subject} from the history
          </Button>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Announcements"
        description="Email events and notices to startups. Each startup gets its own copy, addressed to its founder."
      />

      {!mailEnabled && (
        <Alert tone="error" title="Email isn't set up">
          Set MAIL_PROVIDER and the sender settings on the server to send announcements. You can still write and preview one.
        </Alert>
      )}

      <div className="detail-grid">
        <Card title="New announcement">
          <div className="form-grid">
            <TextField
              className="form-grid__wide"
              label="Subject"
              required
              maxLength={150}
              value={values.subject}
              onChange={set("subject")}
              error={errors.subject}
              placeholder="e.g. Demo Day on 20 December"
            />
            <TextAreaField
              className="form-grid__wide"
              label="Message"
              required
              rows={8}
              maxLength={5000}
              value={values.message}
              onChange={set("message")}
              error={errors.message}
              help="Leave a blank line between paragraphs. Each email starts with “Hello <founder>,” and ends with AIC's sign-off."
            />
            <div className="form-grid__wide form-subheading">Event details</div>
            <TextField label="Date" type="date" optional value={values.event_date} onChange={set("event_date")} error={errors.event_date} />
            <TextField label="Time" optional maxLength={60} value={values.event_time} onChange={set("event_time")} error={errors.event_time} placeholder="e.g. 10:00 AM – 1:00 PM" />
            <TextField className="form-grid__wide" label="Venue" optional maxLength={200} value={values.venue} onChange={set("venue")} error={errors.venue} placeholder="e.g. AIC MUJ auditorium, or Google Meet" />
            <TextField
              label="Link"
              optional
              type="url"
              value={values.link_url}
              onChange={set("link_url")}
              error={errors.link_url}
              placeholder="Registration or meeting link"
              help="Shown as a button in the email."
            />
            <TextField label="Button text" optional maxLength={40} value={values.link_label} onChange={set("link_label")} error={errors.link_label} placeholder="Learn more" />
          </div>
        </Card>

        <div className="detail-aside">
          <Card title="Recipients">
            <div className="stack">
              <fieldset className="announce-audiences" aria-invalid={errors.audiences ? true : undefined}>
                <legend className="field__label">Send to</legend>
                {data.audiences.map((a) => (
                  <label className="checkbox" key={a.key}>
                    <input type="checkbox" checked={values.audiences.includes(a.key)} onChange={() => toggleAudience(a.key)} />
                    <span>
                      {a.label} <span className="muted tabular">({a.count})</span>
                    </span>
                  </label>
                ))}
                {errors.audiences && <div className="field__error">{errors.audiences}</div>}
              </fieldset>
              <SelectField
                label="Sector"
                optional
                placeholder="All sectors"
                options={data.sectors}
                value={values.sector}
                onChange={set("sector")}
              />
              <div className="announce-count">
                <Users aria-hidden="true" />
                <span>
                  {audience ? (
                    <>
                      Will send to <strong>{plural(count, "startup")}</strong>
                    </>
                  ) : (
                    "Counting recipients…"
                  )}
                </span>
              </div>
              {audience?.skipped.length > 0 && (
                <div className="muted announce-skipped">
                  No email address for {audience.skipped.join(", ")}. {audience.skipped.length === 1 ? "It" : "They"} won't receive it.
                </div>
              )}
              {count > 0 && (
                <details className="announce-details">
                  <summary>Show recipients</summary>
                  <RecipientList recipients={audience.recipients} />
                </details>
              )}
              <div className="stack stack--tight">
                <Button icon={Eye} onClick={openPreview} loading={previewing} block>
                  Preview email
                </Button>
                <Button
                  icon={MailCheck}
                  onClick={() => {
                    setTestEmail((current) => current || data.test_email || "");
                    setTestOpen(true);
                  }}
                  disabled={!mailEnabled}
                  block
                >
                  Send a test to myself
                </Button>
                <Button variant="primary" icon={Send} onClick={requestSend} disabled={!mailEnabled || !audience} block>
                  Send to {plural(count, "startup")}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <Card title="Sent announcements" bodyClassName={null} className="announce-history">
        <DataTable
          columns={columns}
          rows={data.items}
          caption="Sent announcements"
          initialSort={null}
          empty={
            <EmptyState icon={Megaphone} title="No announcements yet">
              Announcements you send are listed here with who received them.
            </EmptyState>
          }
        />
      </Card>

      <Dialog open={Boolean(preview)} onClose={() => setPreview(null)} title="Email preview" description={preview?.subject} size="lg" footer={<Button onClick={() => setPreview(null)}>Close</Button>}>
        {preview && <EmailFrame html={preview.html} title="Preview of the announcement email" />}
      </Dialog>

      <Dialog
        open={testOpen}
        onClose={() => setTestOpen(false)}
        title="Send a test email"
        description="Only this address receives it, with “[Test]” before the subject. Nothing is recorded."
        busy={testing}
        footer={
          <>
            <Button onClick={() => setTestOpen(false)} disabled={testing}>
              Cancel
            </Button>
            <Button variant="primary" icon={MailCheck} onClick={sendTest} loading={testing}>
              Send test
            </Button>
          </>
        }
      >
        <TextField label="Send to" type="email" required value={testEmail} onChange={(e) => setTestEmail(e.target.value)} data-autofocus />
      </Dialog>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Send to ${plural(count, "startup")}?`}
        description={`“${values.subject.trim()}” will be emailed to each startup now. This can't be undone.`}
        confirmLabel="Send announcement"
        onConfirm={send}
      />

      <Dialog
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        title={viewing?.subject}
        description={viewing ? `Sent ${formatDateTime(viewing.created_at)}${viewing.sent_by ? ` by ${viewing.sent_by}` : ""} to ${viewing.emailed_count} of ${plural(viewing.recipient_count, "startup")}.` : ""}
        size="lg"
        footer={<Button onClick={() => setViewing(null)}>Close</Button>}
      >
        {viewing && (
          <div className="stack">
            {viewing.failed.length > 0 && (
              <Alert tone="error" title="Not delivered">
                {viewing.failed.join(", ")}
              </Alert>
            )}
            <EmailFrame html={viewing.html} title={`The email sent for ${viewing.subject}`} />
            <details className="announce-details">
              <summary>Recipients ({viewing.recipients.length})</summary>
              <RecipientList recipients={viewing.recipients} />
            </details>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Remove from the history?"
        description="The emails have already been sent; this only removes the record here."
        confirmLabel="Remove"
        tone="danger"
        onConfirm={removeHistory}
      />
    </>
  );
}
