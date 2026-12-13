import { Building, CalendarClock, CircleCheck, Download, ExternalLink, MessagesSquare, Pencil, Plus, Search, SearchX, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { ResourceDialog } from "../../components/ResourceDialog";
import { SummaryTiles } from "../../components/SummaryTiles";
import { Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader } from "../../components/ui";
import { api, downloadFile, formDataFrom, openFile, upload } from "../../lib/api";
import { downloadCsv } from "../../lib/csv";
import { formatDate, initials, safeUrl, splitList, todayIso } from "../../lib/format";
import options from "../../lib/options";
import { useFileObjectUrl } from "../../lib/useFileObjectUrl";
import { useToast } from "../../lib/toast-context";
import { useApi } from "../../lib/useApi";

const ENDPOINT = "/api/admin/partners";
const STATUS_TONE = { Active: "green", "In discussion": "amber", Inactive: "neutral" };
const STATUS_ORDER = Object.fromEntries(options.partnerStatuses.map((status, index) => [status, index]));
const RENEWAL_WINDOW_DAYS = 90;
const RENEWAL_DUE = "renewal"; // status-filter value for agreements ending soon (or ended)
const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);

// Mirrors PARTNER_FIELDS / PARTNER_FILES in backend/aic/forms.py.
const FIELDS = [
  { heading: "Company" },
  { name: "company_name", label: "Company name", required: true, maxLength: 150 },
  { name: "industry", label: "Industry", maxLength: 120, placeholder: "e.g. Cloud computing" },
  { name: "website", label: "Website", type: "url", placeholder: "company.com" },
  { name: "status", label: "Status", type: "select", required: true, options: options.partnerStatuses },
  { heading: "Partnership" },
  { name: "partnership_types", label: "Partnership type", type: "checkboxes", options: options.partnershipTypes, wide: true, inline: true },
  { name: "partner_since", label: "Partner since", type: "date" },
  { name: "valid_until", label: "Agreement valid until", type: "date", help: "Leave blank if it doesn't expire." },
  {
    name: "description",
    label: "What the partnership covers",
    type: "textarea",
    rows: 3,
    maxLength: 4000,
    wide: true,
    placeholder: "e.g. Cloud credits for incubated startups, guest sessions, internships for AIC interns",
  },
  { heading: "Point of contact" },
  { name: "contact_name", label: "Contact person", maxLength: 120 },
  { name: "contact_designation", label: "Designation", maxLength: 120 },
  { name: "contact_email", label: "Email", type: "email" },
  { name: "contact_phone", label: "Phone", type: "tel" },
  { heading: "Files & notes" },
  { name: "logo", label: "Logo", type: "file", kinds: ["image"], preview: true, help: "A square logo looks best" },
  { name: "agreement", label: "Agreement / MoU", type: "file", kinds: ["pdf", "image", "word"] },
  { name: "notes", label: "Internal notes", type: "textarea", rows: 3, maxLength: 4000, wide: true },
];

const validatePartner = (values) =>
  values.partner_since && values.valid_until && values.valid_until < values.partner_since
    ? { valid_until: "Agreement valid until can't be before the partner-since date" }
    : {};

const monthYear = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric" });
const formatMonth = (iso) => (iso ? monthYear.format(new Date(`${iso}T00:00:00`)) : "");

function isoInDays(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** "expired" | "ending" (within the renewal window) | null. Inactive partners need no renewal. */
function renewalState(partner, today, horizon) {
  if (!partner.valid_until || partner.status === "Inactive") return null;
  if (partner.valid_until < today) return "expired";
  return partner.valid_until <= horizon ? "ending" : null;
}

function RenewalBadge({ state, until }) {
  if (state === "expired") return <Badge tone="red">Agreement ended {formatDate(until)}</Badge>;
  if (state === "ending") return <Badge tone="amber">Renewal due {formatDate(until)}</Badge>;
  return null;
}

function PartnerLogo({ partner, large }) {
  const { src } = useFileObjectUrl(partner.files?.logo?.id);
  return (
    <span className={`logo-tile ${large ? "logo-tile--lg" : ""}`} aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span className="logo-tile__initials">{initials(partner.company_name)}</span>}
    </span>
  );
}

function PartnerCard({ partner, renewal, onOpen }) {
  const types = splitList(partner.partnership_types);
  return (
    <li className="partner-card">
      <div className="partner-card__head">
        <PartnerLogo partner={partner} />
        <div className="partner-card__title">
          <h3 className="partner-card__name">
            <button type="button" className="partner-card__open link-reset" onClick={onOpen}>
              {partner.company_name}
            </button>
          </h3>
          {partner.industry && <span className="partner-card__industry">{partner.industry}</span>}
        </div>
        <Badge tone={STATUS_TONE[partner.status] || "neutral"} dot>
          {partner.status}
        </Badge>
      </div>
      {types.length > 0 && (
        <ul className="tag-list" aria-label="Partnership type">
          {types.map((type) => (
            <li key={type}>{type}</li>
          ))}
        </ul>
      )}
      {partner.description && <p className="partner-card__summary">{partner.description}</p>}
      <div className="partner-card__foot">
        <span>{partner.partner_since ? `Partner since ${formatMonth(partner.partner_since)}` : "Start date not recorded"}</span>
        <RenewalBadge state={renewal} until={partner.valid_until} />
      </div>
    </li>
  );
}

function Detail({ label, children, wide }) {
  return (
    <div className={wide ? "is-wide" : undefined}>
      <dt>{label}</dt>
      <dd className={children ? undefined : "is-empty"}>{children || "—"}</dd>
    </div>
  );
}

function PartnerDetails({ partner, renewal, onClose, onEdit, onDelete }) {
  const toast = useToast();
  const types = splitList(partner.partnership_types);
  const agreement = partner.files?.agreement;
  const website = safeUrl(partner.website);
  const run = (action) => action().catch((err) => toast.error(err.message));
  const contact = [partner.contact_name, partner.contact_designation].filter(Boolean).join(", ");

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={partner.company_name}
      description={partner.industry || undefined}
      footer={
        <>
          <Button variant="danger-ghost" icon={Trash2} onClick={onDelete} className="dialog__footer-start">
            Delete
          </Button>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" icon={Pencil} onClick={onEdit} data-autofocus>
            Edit
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="partner-detail__head">
          <PartnerLogo partner={partner} large />
          <div className="stack stack--tight">
            <div className="row row--wrap">
              <Badge tone={STATUS_TONE[partner.status] || "neutral"} dot>
                {partner.status}
              </Badge>
              <RenewalBadge state={renewal} until={partner.valid_until} />
            </div>
            {types.length > 0 && (
              <ul className="tag-list" aria-label="Partnership type">
                {types.map((type) => (
                  <li key={type}>{type}</li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <dl className="details">
          <Detail label="Partner since">{formatDate(partner.partner_since)}</Detail>
          <Detail label="Agreement valid until">{partner.valid_until ? formatDate(partner.valid_until) : partner.partner_since ? "No end date" : ""}</Detail>
          <Detail label="Website">
            {website && (
              <a href={website} target="_blank" rel="noreferrer" className="meta-link">
                {website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
                <ExternalLink aria-hidden="true" />
              </a>
            )}
          </Detail>
          <Detail label="Agreement / MoU">
            {agreement && (
              <span className="row">
                <button type="button" className="link-button" onClick={() => run(() => downloadFile(`/api/admin/files/${agreement.id}`, agreement.original_name))}>
                  {agreement.original_name}
                </button>
                {INLINE_TYPES.has(agreement.content_type) && (
                  <Button size="sm" variant="ghost" iconOnly icon={ExternalLink} onClick={() => run(() => openFile(`/api/admin/files/${agreement.id}`))}>
                    Open {agreement.original_name}
                  </Button>
                )}
              </span>
            )}
          </Detail>
          <Detail label="What the partnership covers" wide>
            {partner.description}
          </Detail>
        </dl>

        <section>
          <h3 className="form-subheading">Point of contact</h3>
          <dl className="details">
            <Detail label="Name" wide>
              {contact}
            </Detail>
            <Detail label="Email">{partner.contact_email && <a href={`mailto:${partner.contact_email}`}>{partner.contact_email}</a>}</Detail>
            <Detail label="Phone">{partner.contact_phone && <a href={`tel:${partner.contact_phone.replace(/[^\d+]/g, "")}`}>{partner.contact_phone}</a>}</Detail>
          </dl>
        </section>

        {partner.notes && (
          <section>
            <h3 className="form-subheading">Internal notes</h3>
            <p className="pre-line">{partner.notes}</p>
          </section>
        )}
      </div>
    </Dialog>
  );
}

export function PartnersPage() {
  const { data, error, loading, reload, setData } = useApi(ENDPOINT);
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [viewingId, setViewingId] = useState(null);
  const [editing, setEditing] = useState(null); // null | { partner: object | null, reopen: boolean }
  const [deleting, setDeleting] = useState(null);

  const partners = data || [];
  const today = todayIso();
  const horizon = isoInDays(RENEWAL_WINDOW_DAYS);
  const renewalOf = (partner) => renewalState(partner, today, horizon);
  const viewing = partners.find((p) => p.id === viewingId);

  const q = query.trim().toLowerCase();
  const rows = partners
    .filter((p) => !typeFilter || splitList(p.partnership_types).includes(typeFilter))
    .filter((p) => !statusFilter || (statusFilter === RENEWAL_DUE ? renewalOf(p) : p.status === statusFilter))
    .filter((p) => !q || ["company_name", "industry", "description", "contact_name", "notes"].some((key) => String(p[key] || "").toLowerCase().includes(q)))
    .sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.company_name.localeCompare(b.company_name));

  const count = (predicate) => partners.filter(predicate).length;
  const toggleStatus = (value) => () => setStatusFilter((current) => (current === value ? "" : value));
  const tiles = [
    { label: "All partners", value: partners.length, hint: `${count((p) => p.status === "Inactive")} inactive`, icon: Building, onClick: () => setStatusFilter(""), active: !statusFilter },
    { label: "Active", value: count((p) => p.status === "Active"), hint: "Partnerships in force", icon: CircleCheck, onClick: toggleStatus("Active"), active: statusFilter === "Active" },
    { label: "In discussion", value: count((p) => p.status === "In discussion"), hint: "Not signed yet", icon: MessagesSquare, onClick: toggleStatus("In discussion"), active: statusFilter === "In discussion" },
    {
      label: "Renewals due",
      value: count((p) => renewalOf(p)),
      hint: `Agreements ending within ${RENEWAL_WINDOW_DAYS} days, or ended`,
      icon: CalendarClock,
      onClick: toggleStatus(RENEWAL_DUE),
      active: statusFilter === RENEWAL_DUE,
    },
  ];

  const save = async ({ values, files, remove }) => {
    const existing = editing.partner;
    const saved = await upload(existing ? `${ENDPOINT}/${existing.id}` : ENDPOINT, formDataFrom(values, files, remove), { method: existing ? "PATCH" : "POST" });
    setData((list) => (existing ? (list || []).map((p) => (p.id === saved.id ? saved : p)) : [saved, ...(list || [])]));
    toast.success(existing ? "Changes saved." : `${saved.company_name} added as a partner.`);
    if (editing.reopen) setViewingId(saved.id);
    setEditing(null);
  };

  const exportCsv = () =>
    downloadCsv(
      `corporate-partners-${todayIso()}.csv`,
      [
        { key: "company_name", label: "Company" },
        { key: "industry", label: "Industry" },
        { key: "partnership_types", label: "Partnership type" },
        { key: "status", label: "Status" },
        { key: "partner_since", label: "Partner since" },
        { key: "valid_until", label: "Agreement valid until" },
        { key: "website", label: "Website" },
        { key: "description", label: "What the partnership covers" },
        { key: "contact_name", label: "Contact person" },
        { key: "contact_designation", label: "Designation" },
        { key: "contact_email", label: "Contact email" },
        { key: "contact_phone", label: "Contact phone" },
        { key: "notes", label: "Internal notes" },
      ],
      rows,
    );

  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <LoadingBlock label="Loading partners…" />;

  return (
    <>
      <PageHeader
        title="Corporate partners"
        description="Companies AIC MUJ has partnered with: what each partnership covers, who to contact and the signed agreement."
        actions={
          <>
            <Button icon={Download} onClick={exportCsv} disabled={!rows.length}>
              Export CSV
            </Button>
            <Button variant="primary" icon={Plus} onClick={() => setEditing({ partner: null, reopen: false })}>
              Add partner
            </Button>
          </>
        }
      />

      {partners.length > 0 && <SummaryTiles tiles={tiles} label="Partner summary" />}

      <Card bodyClassName={null}>
        {partners.length > 0 && (
          <div className="toolbar">
            <div className="input-with-icon">
              <Search aria-hidden="true" />
              <input type="search" className="input" placeholder="Search companies" aria-label="Search partners" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <select className="select" aria-label="Filter by partnership type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All partnership types</option>
              {options.partnershipTypes.map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
            <select className="select" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {options.partnerStatuses.map((status) => (
                <option key={status}>{status}</option>
              ))}
              <option value={RENEWAL_DUE}>Renewal due</option>
            </select>
            <span className="toolbar__spacer" />
            <span className="muted tabular">{rows.length} shown</span>
          </div>
        )}

        {partners.length === 0 ? (
          <EmptyState
            icon={Building}
            title="No corporate partners yet"
            action={
              <Button variant="primary" icon={Plus} onClick={() => setEditing({ partner: null, reopen: false })}>
                Add partner
              </Button>
            }
          >
            Add the companies AIC MUJ has partnered with: their logo, what the partnership covers, a point of contact and the signed agreement.
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState icon={SearchX} title="No matches">
            Try a different search or filter.
          </EmptyState>
        ) : (
          <ul className="partner-grid">
            {rows.map((partner) => (
              <PartnerCard key={partner.id} partner={partner} renewal={renewalOf(partner)} onOpen={() => setViewingId(partner.id)} />
            ))}
          </ul>
        )}
      </Card>

      {viewing && !editing && (
        <PartnerDetails
          partner={viewing}
          renewal={renewalOf(viewing)}
          onClose={() => setViewingId(null)}
          onEdit={() => {
            setEditing({ partner: viewing, reopen: true });
            setViewingId(null);
          }}
          onDelete={() => {
            setDeleting(viewing);
            setViewingId(null);
          }}
        />
      )}

      {editing && (
        <ResourceDialog
          title={editing.partner ? `Edit ${editing.partner.company_name}` : "Add corporate partner"}
          submitLabel={editing.partner ? "Save changes" : "Add partner"}
          fields={FIELDS}
          initial={editing.partner || { status: "Active", partner_since: todayIso() }}
          currentFiles={editing.partner?.files}
          validate={validatePartner}
          onSubmit={save}
          onClose={() => {
            if (editing.reopen) setViewingId(editing.partner.id);
            setEditing(null);
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete ${deleting.company_name}?` : ""}
        description="The partner, its logo and agreement are permanently deleted."
        confirmLabel="Delete partner"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`${ENDPOINT}/${deleting.id}`, { method: "DELETE" });
            setData((list) => list.filter((p) => p.id !== deleting.id));
            toast.success(`${deleting.company_name} deleted.`);
          } catch (err) {
            toast.error(err.message);
            throw err;
          }
        }}
      />
    </>
  );
}
