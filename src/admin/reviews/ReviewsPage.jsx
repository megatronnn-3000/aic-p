import { BellRing, CalendarClock, CircleCheckBig, Copy, Download, Inbox, Search, SearchX, Send, Siren, Users } from "lucide-react";
import { useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { DataTable } from "../../components/DataTable";
import { ConfirmDialog } from "../../components/Dialog";
import { HealthBadge, ReviewStatusBadge } from "../../components/MonthlyReviews";
import { SummaryTiles } from "../../components/SummaryTiles";
import { Alert, Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader } from "../../components/ui";
import { api } from "../../lib/api";
import { downloadCsv } from "../../lib/csv";
import { formatDate, plural, splitList } from "../../lib/format";
import { REVIEW_METRICS, copyLink, formatPeriod, previousPeriod, recentPeriods } from "../../lib/reviews";
import { useToast } from "../../lib/toast-context";
import { useApi } from "../../lib/useApi";

const NOT_REQUESTED = "Not requested";
const statusOf = (row) => row.review?.status || NOT_REQUESTED;

/** Where a startup's Monthly reviews tab lives. */
function reviewsTabPath(ownerType, ownerId) {
  return ownerType === "startup" ? `/admin/incubation/startups/${ownerId}?tab=reviews` : `/admin/pre-incubation/applications/${ownerId}?tab=reviews`;
}

const muted = (value) => value || <span className="muted">—</span>;

export function ReviewsPage() {
  const toast = useToast();
  const { refreshCounts } = useOutletContext() || {};
  const [params, setParams] = useSearchParams();
  const periods = recentPeriods(12);
  const period = periods.includes(params.get("month")) ? params.get("month") : previousPeriod();
  const { data, error, loading, reload } = useApi(`/api/admin/reviews?period=${period}`);
  const [query, setQuery] = useState("");
  const [program, setProgram] = useState("");
  const [status, setStatus] = useState("");
  const [bulk, setBulk] = useState(null); // "request" | "remind"

  const items = data?.items || [];
  const counts = { [NOT_REQUESTED]: 0, Requested: 0, Submitted: 0, Reviewed: 0 };
  items.forEach((row) => (counts[statusOf(row)] += 1));
  const atRisk = items.filter((row) => ["At risk", "Needs attention"].includes(row.review?.health)).length;

  const q = query.trim().toLowerCase();
  const rows = items.filter(
    (row) =>
      (!program || row.owner_type === program) &&
      (!status || (status === "concern" ? ["At risk", "Needs attention"].includes(row.review?.health) : statusOf(row) === status)) &&
      (!q || [row.startup_name, row.founder, row.email].some((v) => String(v || "").toLowerCase().includes(q))),
  );

  const tile = (key, label, icon, value, hint) => ({
    label,
    icon,
    value,
    hint,
    active: status === key,
    onClick: () => setStatus((current) => (current === key ? "" : key)),
  });
  const tiles = [
    tile(NOT_REQUESTED, "Not requested", Inbox, counts[NOT_REQUESTED], counts[NOT_REQUESTED] ? "Not asked yet" : "Everyone has been asked"),
    tile("Requested", "Awaiting startup", CalendarClock, counts.Requested, "Asked, no update yet"),
    tile("Submitted", "To review", Users, counts.Submitted, "Update received"),
    tile("Reviewed", "Reviewed", CircleCheckBig, counts.Reviewed, `of ${plural(items.length, "startup")}`),
    tile("concern", "Needs attention / at risk", Siren, atRisk, "From AIC's review"),
  ];

  const columns = [
    {
      key: "startup_name",
      header: "Startup",
      render: (row) => (
        <div>
          <Link to={reviewsTabPath(row.owner_type, row.owner_id)} className="table__primary table-link">
            {row.startup_name}
          </Link>
          <div className="table__secondary">{row.founder || row.email}</div>
        </div>
      ),
    },
    { key: "program", header: "Program" },
    {
      key: "status",
      header: "Status",
      sortValue: (row) => [NOT_REQUESTED, "Requested", "Submitted", "Reviewed"].indexOf(statusOf(row)),
      render: (row) =>
        row.review ? (
          <span className="row" style={{ gap: 6 }}>
            <ReviewStatusBadge status={row.review.status} />
            {row.review.reminder_count > 0 && <span className="muted nowrap">{plural(row.review.reminder_count, "reminder")}</span>}
          </span>
        ) : (
          <Badge>{NOT_REQUESTED}</Badge>
        ),
    },
    { key: "health", header: "Health", sortValue: (row) => row.review?.health || "", render: (row) => (row.review?.health ? <HealthBadge health={row.review.health} /> : <span className="muted">—</span>) },
    ...REVIEW_METRICS.filter((m) => ["revenue", "team_size"].includes(m.name)).map((m) => ({
      key: m.name,
      header: m.short,
      numeric: true,
      className: "nowrap tabular",
      sortValue: (row) => (row.review?.[m.name] ? Number(row.review[m.name]) : ""),
      render: (row) => muted(m.format(row.review?.[m.name] ?? "")),
    })),
    {
      key: "help_areas",
      header: "Help asked for",
      sortValue: (row) => row.review?.help_areas || "",
      render: (row) => {
        const areas = splitList(row.review?.help_areas);
        return areas.length ? <span className="review-help-cell">{areas.join(", ")}</span> : <span className="muted">—</span>;
      },
    },
    { key: "submitted_at", header: "Answered", className: "nowrap", sortValue: (row) => row.review?.submitted_at || "", render: (row) => muted(formatDate(row.review?.submitted_at)) },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      sortable: false,
      render: (row) =>
        row.review && (
          <Button size="sm" variant="ghost" iconOnly icon={Copy} onClick={() => copyLink(row.review.link, toast)}>
            Copy the link to {row.startup_name}'s form
          </Button>
        ),
    },
  ];

  const exportCsv = () => {
    const review = (key) => (row) => row.review?.[key] ?? "";
    downloadCsv(`monthly-reviews-${period}.csv`, [
      { key: "startup_name", label: "Startup" },
      { key: "founder", label: "Founder" },
      { key: "email", label: "Email" },
      { key: "program", label: "Program" },
      { label: "Month", value: () => formatPeriod(period) },
      { label: "Status", value: statusOf },
      { label: "Requested on", value: (row) => (row.review ? formatDate(row.review.requested_at) : "") },
      { label: "Reminders", value: review("reminder_count") },
      { label: "Answered on", value: (row) => formatDate(row.review?.submitted_at) },
      { label: "Answered by", value: review("submitted_by") },
      { label: "Revenue this month (₹)", value: review("revenue") },
      { label: "Customers / users", value: review("customers") },
      { label: "Team size", value: review("team_size") },
      { label: "Funds raised to date (₹)", value: review("funds_raised_total") },
      { label: "Runway (months)", value: review("runway_months") },
      { label: "Stage", value: review("stage") },
      { label: "Highlights", value: review("highlights") },
      { label: "Challenges", value: review("challenges") },
      { label: "Goals for next month", value: review("next_goals") },
      { label: "Help areas", value: review("help_areas") },
      { label: "Help needed", value: review("help_needed") },
      { label: "AIC support rating (1-5)", value: review("aic_rating") },
      { label: "Feedback for AIC", value: review("aic_feedback") },
      { label: "Health", value: review("health") },
      { label: "Reviewer comments", value: review("review_notes") },
      { label: "Action items", value: review("action_items") },
      { label: "Follow up on", value: review("follow_up_on") },
      { label: "Reviewed by", value: review("reviewer") },
      { label: "Reviewed on", value: (row) => formatDate(row.review?.reviewed_at) },
    ], rows);
  };

  const runBulk = async () => {
    const remind = bulk === "remind";
    try {
      const result = await api(`/api/admin/reviews/${remind ? "remind" : "request"}`, { method: "POST", json: { period } });
      const done = remind ? result.reminded : result.created;
      const noun = remind ? "reminder" : "request";
      toast.success(
        result.mail_enabled
          ? `${plural(done, noun)} sent for ${formatPeriod(period)}.`
          : `${plural(done, noun)} recorded. Email isn't set up, so copy each link and send it yourself.`,
      );
      reload();
      refreshCounts?.();
    } catch (err) {
      toast.error(err.message);
      throw err;
    }
  };

  const anyFilter = q || program || status;
  return (
    <>
      <PageHeader
        title="Monthly reviews"
        description="Each month, every startup in pre-incubation and incubation is asked how it's going through an emailed link. Review the updates here."
        actions={
          <>
            <Button icon={Download} onClick={exportCsv} disabled={!rows.length}>
              Export CSV
            </Button>
            <Button icon={BellRing} onClick={() => setBulk("remind")} disabled={!counts.Requested}>
              Remind {counts.Requested || ""} pending
            </Button>
            <Button variant="primary" icon={Send} onClick={() => setBulk("request")} disabled={!counts[NOT_REQUESTED]}>
              Request from {counts[NOT_REQUESTED] ? plural(counts[NOT_REQUESTED], "startup") : "all"}
            </Button>
          </>
        }
      />

      {data && !data.mail_enabled && (
        <Alert title="Email isn't set up">
          Requests and reminders are recorded but not emailed. Copy each startup's link from the table and send it yourself.
        </Alert>
      )}

      {items.length > 0 && <SummaryTiles tiles={tiles} label={`Monthly reviews for ${formatPeriod(period)} by status`} />}

      <Card bodyClassName={null}>
        <div className="toolbar">
          <select
            className="select"
            aria-label="Month"
            value={period}
            onChange={(e) => {
              setParams(e.target.value === previousPeriod() ? {} : { month: e.target.value }, { replace: true });
              setStatus("");
            }}
          >
            {periods.map((p) => (
              <option key={p} value={p}>
                {formatPeriod(p)}
              </option>
            ))}
          </select>
          <div className="input-with-icon">
            <Search aria-hidden="true" />
            <input type="search" className="input" placeholder="Search startups" aria-label="Search startups" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <select className="select" aria-label="Filter by program" value={program} onChange={(e) => setProgram(e.target.value)}>
            <option value="">All programs</option>
            <option value="preincubation">Pre-incubation</option>
            <option value="startup">Incubation</option>
          </select>
          <span className="toolbar__spacer" />
          <span className="muted tabular">{loading && !data ? "" : `${rows.length} shown`}</span>
        </div>
        {error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : loading && !data ? (
          <LoadingBlock />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(row) => `${row.owner_type}-${row.owner_id}`}
            caption={`Monthly reviews for ${formatPeriod(period)}`}
            initialSort={{ key: "status", dir: "desc" }}
            empty={
              items.length === 0 ? (
                <EmptyState icon={Users} title="No startups in a program">
                  Approved pre-incubation applications and incubated startups that haven't graduated are listed here.
                </EmptyState>
              ) : (
                <EmptyState icon={SearchX} title="No matches">
                  {anyFilter ? "Try a different search, program or status." : null}
                </EmptyState>
              )
            }
          />
        )}
      </Card>

      <ConfirmDialog
        open={bulk === "request"}
        onClose={() => setBulk(null)}
        title={`Request ${formatPeriod(period)} updates?`}
        description={`${plural(counts[NOT_REQUESTED], "startup")} that ${counts[NOT_REQUESTED] === 1 ? "hasn't" : "haven't"} been asked yet will be emailed a link to the update form. Startups that were already asked aren't emailed again.`}
        confirmLabel="Send requests"
        onConfirm={runBulk}
      />
      <ConfirmDialog
        open={bulk === "remind"}
        onClose={() => setBulk(null)}
        title={`Remind ${plural(counts.Requested, "startup")}?`}
        description={`Startups that haven't sent their ${formatPeriod(period)} update get a reminder email with the same link.`}
        confirmLabel="Send reminders"
        onConfirm={runBulk}
      />
    </>
  );
}
