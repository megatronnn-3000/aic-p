import { BellRing, CalendarCheck, ChevronDown, ChevronUp, ClipboardCheck, Copy, CopyCheck, RotateCcw, Send, Trash2, TrendingDown, TrendingUp, UserRoundPen } from "lucide-react";
import { useId, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { api } from "../lib/api";
import { formatDate, plural, splitList } from "../lib/format";
import options from "../lib/options";
import {
  HEALTH_TONE,
  PROFILE_TARGETS,
  REVIEW_METRICS,
  REVIEW_SECTIONS,
  REVIEW_STATUS,
  change,
  copyLink,
  currentPeriod,
  formatPeriod,
  previousPeriod,
  recentPeriods,
} from "../lib/reviews";
import { useApi } from "../lib/useApi";
import { useToast } from "../lib/toast-context";
import { ConfirmDialog, Dialog } from "./Dialog";
import { ChoiceField, SelectField, TextAreaField, TextField } from "./fields";
import { FileList } from "./FileList";
import { Alert, Badge, Button, Card, EmptyState, ErrorState, LoadingBlock } from "./ui";

export function ReviewStatusBadge({ status }) {
  const meta = REVIEW_STATUS[status] || { label: status, tone: "neutral" };
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function HealthBadge({ health }) {
  if (!health) return null;
  return <Badge tone={HEALTH_TONE[health] || "neutral"}>{health}</Badge>;
}

const submitted = (review) => review.status !== "Requested";

/**
 * Monthly reviews of one startup. `ownerType` is "preincubation" or "startup".
 * `onProfileChange` runs after figures are copied into the startup's profile.
 */
export function MonthlyReviews({ ownerType, ownerId, startupName, onProfileChange }) {
  const toast = useToast();
  const { refreshCounts } = useOutletContext() || {};
  const { data, error, loading, reload, setData } = useApi(`/api/admin/${ownerType}/${ownerId}/reviews`);
  const [requesting, setRequesting] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [applying, setApplying] = useState(null);
  const [expanded, setExpanded] = useState(null); // review id; null = the newest

  if (error && !data) return <ErrorState error={error} onRetry={reload} title="Monthly reviews couldn't be loaded" />;
  if (loading && !data) return <LoadingBlock />;

  const items = data.items;
  const replace = (saved) => {
    setData((prev) => ({ ...prev, items: prev.items.map((r) => (r.id === saved.id ? { ...r, ...saved } : r)) }));
    refreshCounts?.();
  };
  const openId = expanded ?? items[0]?.id;
  const reportedCount = items.filter(submitted).length;
  const latest = items.find((r) => r.health);

  const requestButton = (
    <Button variant="primary" size={items.length ? "sm" : undefined} icon={Send} onClick={() => setRequesting(true)}>
      Request update
    </Button>
  );

  return (
    <div className="stack">
      {!data.mail_enabled && (
        <Alert tone="info" title="Email isn't set up">
          Requests and reminders can't be emailed. Use “Copy link” on a review and send the link to the startup yourself.
        </Alert>
      )}

      {reportedCount > 0 && <TrendCard items={items} />}

      <Card
        title="Monthly reviews"
        subtitle={
          items.length
            ? `${plural(items.length, "month")} requested · ${reportedCount} answered${latest ? ` · Latest health: ${latest.health}` : ""}`
            : "Ask the startup each month how it's going, then review its update."
        }
        actions={items.length > 0 && requestButton}
        bodyClassName={items.length ? "card__body stack" : null}
      >
        {items.length === 0 ? (
          <EmptyState icon={CalendarCheck} title="No monthly reviews yet" action={requestButton}>
            {startupName} gets an email with a link to a short form: key numbers, highlights, challenges, next month's goals and
            the help it needs. No login is needed.
          </EmptyState>
        ) : (
          items.map((review, index) => (
            <ReviewItem
              key={review.id}
              review={review}
              previous={items.slice(index + 1).find(submitted)}
              open={review.id === openId}
              onToggle={() => setExpanded(review.id === openId ? -1 : review.id)}
              onChange={replace}
              onApply={() => setApplying(review)}
              onDelete={() => setDeleting(review)}
            />
          ))
        )}
      </Card>

      {requesting && (
        <RequestDialog
          ownerType={ownerType}
          ownerId={ownerId}
          email={data.email}
          mailEnabled={data.mail_enabled}
          taken={items.map((r) => r.period)}
          onClose={() => setRequesting(false)}
          onCreated={(review) => {
            setData((prev) => ({ ...prev, items: [...prev.items, review].sort((a, b) => b.period.localeCompare(a.period)) }));
            setExpanded(review.id);
          }}
        />
      )}

      {applying && (
        <ApplyDialog
          ownerType={ownerType}
          review={applying}
          profile={data.profile}
          onClose={() => setApplying(null)}
          onApplied={(profile) => {
            setData((prev) => ({ ...prev, profile }));
            onProfileChange?.();
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete the ${deleting.period_label} review?` : ""}
        description="The review and anything the startup sent for it, including attachments, are permanently deleted. The startup's link stops working."
        confirmLabel="Delete review"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/api/admin/reviews/${deleting.id}`, { method: "DELETE" });
            setData((prev) => ({ ...prev, items: prev.items.filter((r) => r.id !== deleting.id) }));
            refreshCounts?.();
            toast.success(`${deleting.period_label} review deleted.`);
          } catch (err) {
            toast.error(err.message);
            throw err;
          }
        }}
      />
    </div>
  );
}

/* ---------- trend ---------- */

function Change({ current, previous }) {
  const pct = change(current, previous);
  if (pct === null || pct === 0) return null;
  const Icon = pct > 0 ? TrendingUp : TrendingDown;
  return (
    <span className={`trend-change ${pct > 0 ? "is-up" : "is-down"}`} title="Change since the previous update">
      <Icon aria-hidden="true" />
      {pct > 0 ? "+" : ""}
      {pct}%
    </span>
  );
}

function TrendCard({ items }) {
  const rows = items.filter(submitted);
  return (
    <Card title="Trend" subtitle="Reported figures by month, newest first, with the change since the previous update." bodyClassName={null}>
      <div className="table-wrap">
        <table className="table trend-table">
          <caption className="sr-only">Reported figures by month</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              {REVIEW_METRICS.map((m) => (
                <th key={m.name} scope="col" className="is-numeric">
                  {m.short}
                </th>
              ))}
              <th scope="col">Health</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((review, i) => {
              const previous = rows[i + 1];
              return (
                <tr key={review.id}>
                  <th scope="row" className="nowrap">
                    {formatPeriod(review.period, true)}
                  </th>
                  {REVIEW_METRICS.map((m) => (
                    <td key={m.name} className="is-numeric tabular nowrap">
                      {m.format(review[m.name]) || <span className="muted">—</span>}
                      {previous && <Change current={review[m.name]} previous={previous[m.name]} />}
                    </td>
                  ))}
                  <td>{review.health ? <HealthBadge health={review.health} /> : <span className="muted">Not reviewed</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- one month ---------- */

function ReviewItem({ review, previous, open, onToggle, onChange, onApply, onDelete }) {
  const toast = useToast();
  const [reminding, setReminding] = useState(false);
  const bodyId = useId();
  const answered = submitted(review);

  const remind = async () => {
    setReminding(true);
    try {
      const saved = await api(`/api/admin/reviews/${review.id}/remind`, { method: "POST" });
      onChange(saved);
      toast.success(saved.email_sent ? `Reminder emailed to ${saved.sent_to}.` : "Reminder recorded. Email isn't set up, so copy the link and send it yourself.");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setReminding(false);
    }
  };

  const meta = [`Requested ${formatDate(review.requested_at)}`];
  if (review.reminder_count) meta.push(`reminded ${plural(review.reminder_count, "time")}`);
  if (review.submitted_at) meta.push(`answered ${formatDate(review.submitted_at)}${review.submitted_by ? ` by ${review.submitted_by}` : ""}`);
  if (review.reviewed_at) meta.push(`reviewed ${formatDate(review.reviewed_at)}`);

  return (
    <article className={`review-item ${open ? "is-open" : ""}`}>
      <header className="review-item__header">
        <button type="button" className="review-item__toggle link-reset" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          <span>
            <span className="review-item__title">
              {review.period_label}
              <ReviewStatusBadge status={review.status} />
              <HealthBadge health={review.health} />
            </span>
            <span className="review-item__meta">{meta.join(" · ")}</span>
          </span>
        </button>
        <span className="review-item__actions">
          {review.status === "Requested" && (
            <Button size="sm" icon={BellRing} loading={reminding} onClick={remind}>
              Remind
            </Button>
          )}
          {answered && (
            <Button size="sm" icon={UserRoundPen} onClick={onApply}>
              Apply to profile
            </Button>
          )}
          <Button size="sm" variant="ghost" iconOnly icon={Copy} onClick={() => copyLink(review.link, toast)}>
            Copy link to the startup's form
          </Button>
          <Button size="sm" variant="danger-ghost" iconOnly icon={Trash2} onClick={onDelete}>
            Delete the {review.period_label} review
          </Button>
        </span>
      </header>

      {open && (
        <div className="review-item__body" id={bodyId}>
          {!answered ? (
            <p className="muted">
              Waiting for the startup's update. The link was sent to {review.sent_to || "the startup's email"}; it can be used until AIC
              completes the review.
            </p>
          ) : (
            <StartupUpdate review={review} previous={previous} />
          )}
          <StaffReview review={review} onChange={onChange} />
        </div>
      )}
    </article>
  );
}

function StartupUpdate({ review, previous }) {
  const helpAreas = splitList(review.help_areas);
  const reported = REVIEW_METRICS.filter((m) => review[m.name] !== "");
  return (
    <div className="stack">
      {(reported.length > 0 || review.stage) && (
        <dl className="details review-metrics">
          {reported.map((m) => (
            <div key={m.name}>
              <dt>{m.label}</dt>
              <dd className="tabular">
                {m.format(review[m.name])}
                {previous && <Change current={review[m.name]} previous={previous[m.name]} />}
              </dd>
            </div>
          ))}
          {review.stage && (
            <div>
              <dt>Current stage</dt>
              <dd>{review.stage}</dd>
            </div>
          )}
        </dl>
      )}

      {previous?.next_goals && (
        <div className="review-compare">
          <div>
            <h4 className="review-section__label">Goals set for {formatPeriod(previous.period)}</h4>
            <p className="prewrap">{previous.next_goals}</p>
          </div>
          <div>
            <h4 className="review-section__label">What happened: highlights</h4>
            <p className="prewrap">{review.highlights || <span className="muted">Not answered</span>}</p>
          </div>
        </div>
      )}

      {REVIEW_SECTIONS.filter((s) => review[s.name] && !(previous?.next_goals && s.name === "highlights")).map((section) => (
        <div key={section.name}>
          <h4 className="review-section__label">{section.label}</h4>
          {section.name === "help_needed" && helpAreas.length > 0 && <HelpAreas areas={helpAreas} />}
          <p className="prewrap">{review[section.name]}</p>
        </div>
      ))}
      {!review.help_needed && helpAreas.length > 0 && (
        <div>
          <h4 className="review-section__label">Help needed from AIC</h4>
          <HelpAreas areas={helpAreas} />
        </div>
      )}

      {review.aic_rating && (
        <p>
          <span className="review-section__label">AIC support rating </span>
          <strong className="tabular">{review.aic_rating} / 5</strong>
        </p>
      )}

      {review.files?.length > 0 && (
        <div>
          <h4 className="review-section__label">Attachments</h4>
          <FileList files={review.files} labels={{ attachments: "Attachment" }} />
        </div>
      )}
    </div>
  );
}

function HelpAreas({ areas }) {
  return (
    <p className="row review-help" style={{ gap: 6, flexWrap: "wrap" }}>
      {areas.map((area) => (
        <Badge key={area} tone="orange">
          {area}
        </Badge>
      ))}
    </p>
  );
}

const STAFF_FIELDS = ["health", "review_notes", "action_items", "follow_up_on", "reviewer"];

function StaffReview({ review, onChange }) {
  const toast = useToast();
  const [editing, setEditing] = useState(review.status !== "Reviewed");
  const [values, setValues] = useState(() => Object.fromEntries(STAFF_FIELDS.map((f) => [f, review[f] || ""])));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null); // "save" | "complete" | "reopen"
  const answered = submitted(review);

  const set = (name, value) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }));
  };

  const save = async (status, action) => {
    if (status === "Reviewed" && !values.health) {
      setErrors({ health: "Choose the startup's health before completing the review." });
      return;
    }
    setBusy(action);
    try {
      const saved = await api(`/api/admin/reviews/${review.id}`, { method: "PATCH", json: status ? { ...values, status } : values });
      onChange(saved);
      setEditing(saved.status !== "Reviewed");
      toast.success(
        action === "complete" ? `${review.period_label} review completed. The startup's form is now read-only.` : action === "reopen" ? "Review reopened. The startup can change its update again." : "Review notes saved.",
      );
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  if (!editing) {
    return (
      <section className="review-staff">
        <div className="review-staff__head">
          <h4 className="review-staff__title">
            <ClipboardCheck aria-hidden="true" />
            AIC review
          </h4>
          <span className="row" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="sm" icon={RotateCcw} loading={busy === "reopen"} onClick={() => save("Submitted", "reopen")}>
              Reopen for startup
            </Button>
          </span>
        </div>
        <dl className="details">
          <div>
            <dt>Health</dt>
            <dd>
              <HealthBadge health={review.health} />
            </dd>
          </div>
          {review.reviewer && (
            <div>
              <dt>Reviewed by</dt>
              <dd>{review.reviewer}</dd>
            </div>
          )}
          {review.follow_up_on && (
            <div>
              <dt>Follow up on</dt>
              <dd>{formatDate(review.follow_up_on)}</dd>
            </div>
          )}
          {review.review_notes && (
            <div className="is-wide">
              <dt>Comments</dt>
              <dd className="prewrap">{review.review_notes}</dd>
            </div>
          )}
          {review.action_items && (
            <div className="is-wide">
              <dt>Action items</dt>
              <dd className="prewrap">{review.action_items}</dd>
            </div>
          )}
        </dl>
      </section>
    );
  }

  return (
    <section className="review-staff">
      <div className="review-staff__head">
        <h4 className="review-staff__title">
          <ClipboardCheck aria-hidden="true" />
          AIC review
        </h4>
        {!answered && <span className="muted">You can keep notes now and complete the review once the update arrives.</span>}
      </div>
      <div className="form-grid form-grid--tight">
        <ChoiceField
          label="Health"
          name={`health-${review.id}`}
          options={options.reviewHealth}
          value={values.health}
          onChange={(value) => set("health", value)}
          error={errors.health}
          disabled={Boolean(busy)}
          inline
          className="form-grid__wide"
        />
        <TextAreaField
          label="Comments"
          rows={3}
          maxLength={4000}
          value={values.review_notes}
          error={errors.review_notes}
          disabled={Boolean(busy)}
          onChange={(e) => set("review_notes", e.target.value)}
          className="form-grid__wide"
        />
        <TextAreaField
          label="Action items"
          help="One per line, with who does it, e.g. “Intro to Dr. Rao (Priya)”."
          rows={3}
          maxLength={4000}
          value={values.action_items}
          error={errors.action_items}
          disabled={Boolean(busy)}
          onChange={(e) => set("action_items", e.target.value)}
          className="form-grid__wide"
        />
        <TextField label="Follow up on" type="date" value={values.follow_up_on} error={errors.follow_up_on} disabled={Boolean(busy)} onChange={(e) => set("follow_up_on", e.target.value)} />
        <TextField label="Reviewed by" maxLength={120} value={values.reviewer} error={errors.reviewer} disabled={Boolean(busy)} onChange={(e) => set("reviewer", e.target.value)} />
      </div>
      <div className="review-staff__footer">
        {review.status === "Reviewed" && (
          <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
        <Button loading={busy === "save"} disabled={Boolean(busy)} onClick={() => save(null, "save")}>
          Save notes
        </Button>
        {answered && (
          <Button variant="primary" icon={CopyCheck} loading={busy === "complete"} disabled={Boolean(busy)} onClick={() => save("Reviewed", "complete")}>
            {review.status === "Reviewed" ? "Save review" : "Complete review"}
          </Button>
        )}
      </div>
    </section>
  );
}

/* ---------- dialogs ---------- */

function RequestDialog({ ownerType, ownerId, email, mailEnabled, taken, onClose, onCreated }) {
  const toast = useToast();
  const choices = recentPeriods(12).filter((p) => !taken.includes(p));
  const preferred = [previousPeriod(), currentPeriod()].find((p) => choices.includes(p));
  const [period, setPeriod] = useState(preferred || choices[0] || "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const submit = async () => {
    setBusy(true);
    try {
      const review = await api(`/api/admin/${ownerType}/${ownerId}/reviews`, { method: "POST", json: { period } });
      onCreated(review);
      toast.success(review.email_sent ? `Update for ${review.period_label} requested. ${email} has been emailed.` : `Update for ${review.period_label} requested. Copy the link and send it to the startup.`);
      onClose();
    } catch (err) {
      setProblem(err.fields?.period || err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      busy={busy}
      title="Request a monthly update"
      description={
        mailEnabled
          ? `We'll email ${email} a link to the update form. The startup doesn't need to sign in.`
          : "Email isn't set up, so nothing is sent. After creating the request, copy its link and send it to the startup."
      }
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" icon={Send} loading={busy} disabled={!period} onClick={submit}>
            {mailEnabled ? "Send request" : "Create request"}
          </Button>
        </>
      }
    >
      {choices.length === 0 ? (
        <p className="muted">Every month in the last year has already been requested.</p>
      ) : (
        <SelectField
          label="Month to review"
          help="Usually last month: the startup reports how that month went."
          required
          value={period}
          error={problem}
          options={choices.map((p) => ({ value: p, label: formatPeriod(p) }))}
          onChange={(e) => {
            setPeriod(e.target.value);
            setProblem("");
          }}
          data-autofocus
        />
      )}
    </Dialog>
  );
}

function ApplyDialog({ ownerType, review, profile, onClose, onApplied }) {
  const toast = useToast();
  const targets = PROFILE_TARGETS[ownerType].filter((t) => review[t.name] !== "" && review[t.name] != null);
  const changed = targets.filter((t) => String(review[t.name]) !== String(profile[t.name] ?? ""));
  const [chosen, setChosen] = useState(() => changed.map((t) => t.name));
  const [busy, setBusy] = useState(false);
  const shown = (target, value) => (value ? target.format(value) || value : "Not recorded");

  const submit = async () => {
    setBusy(true);
    try {
      const result = await api(`/api/admin/reviews/${review.id}/apply`, { method: "POST", json: { fields: chosen } });
      onApplied(result.profile);
      toast.success(`Profile updated with ${plural(result.applied.length, "figure")} from ${review.period_label}.`);
      onClose();
    } catch (err) {
      toast.error(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      busy={busy}
      title={`Apply ${review.period_label} figures to the profile`}
      description="Copy what the startup reported into its profile. Untick anything you don't want to change."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!chosen.length} onClick={submit}>
            Update profile
          </Button>
        </>
      }
    >
      {changed.length === 0 ? (
        <p className="muted">{targets.length ? "The profile already matches this update." : "This update has no figures that belong in the profile."}</p>
      ) : (
        <ul className="apply-list">
          {changed.map((target) => (
            <li key={target.name}>
              <label className="apply-list__row">
                <input
                  type="checkbox"
                  checked={chosen.includes(target.name)}
                  disabled={busy}
                  onChange={() => setChosen((prev) => (prev.includes(target.name) ? prev.filter((n) => n !== target.name) : [...prev, target.name]))}
                />
                <span>
                  <strong>{target.label}</strong>
                  <span className="apply-list__change">
                    <span className="muted">{shown(target, profile[target.name])}</span> → {shown(target, review[target.name])}
                  </span>
                  {target.name === "stage" && review.stage === options.graduatedStartupStage && ownerType === "startup" && (
                    <span className="field__help">Startups at the “{options.graduatedStartupStage}” stage are listed as graduated.</span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
