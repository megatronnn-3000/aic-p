import { Coins, Download, ExternalLink, HandCoins, Pencil, Plus, Rocket, Search, SearchX, Trash2, UserPlus, UserRoundCheck, UserRoundSearch, UsersRound } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { DataTable } from "../../components/DataTable";
import { ConfirmDialog } from "../../components/Dialog";
import { ResourceDialog } from "../../components/ResourceDialog";
import { SummaryTiles } from "../../components/SummaryTiles";
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader } from "../../components/ui";
import { api } from "../../lib/api";
import { downloadCsv } from "../../lib/csv";
import { formatAmount, formatDate, plural, safeUrl, todayIso } from "../../lib/format";
import options from "../../lib/options";
import { useToast } from "../../lib/toast-context";
import { useApi } from "../../lib/useApi";

const MAX_CHIPS = 4;
const invested = (entry) => entry.startups.reduce((total, s) => total + (Number(s.amount) || 0), 0);
const isMentoring = (entry) => entry.startups.some((s) => s.status !== "Completed");
const startupCount = (entries, keep = () => true) =>
  new Set(entries.flatMap((e) => e.startups.filter(keep).map((s) => `${s.owner_type}:${s.owner_id}`))).size;

function startupPath(link, kind) {
  return link.owner_type === "preincubation" ? `/admin/pre-incubation/applications/${link.owner_id}?tab=${kind}` : `/admin/incubation/startups/${link.owner_id}`;
}

// Profile fields mirror MENTOR_PROFILE_FIELDS / INVESTOR_PROFILE_FIELDS in backend/aic/forms.py.
const KINDS = {
  mentors: {
    title: "Mentors",
    singular: "Mentor",
    noun: "mentor",
    endpoint: "/api/admin/directory/mentors",
    icon: UserRoundCheck,
    description: "Your mentor network, and the startups each mentor is guiding.",
    emptyText: "Add mentors here, or assign them from a pre-incubated startup's Mentors tab: everyone assigned there is listed here automatically.",
    linkedHeading: "Mentoring",
    fields: [
      { name: "name", label: "Mentor name", required: true, maxLength: 150 },
      { name: "organisation", label: "Organisation / designation", maxLength: 200, placeholder: "e.g. Partner, Acme Ventures" },
      { name: "expertise", label: "Areas of expertise", maxLength: 200, wide: true, placeholder: "e.g. Go-to-market, Fundraising, Hardware" },
      { name: "email", label: "Email", type: "email" },
      { name: "phone", label: "Phone", type: "tel" },
      { name: "linkedin", label: "LinkedIn profile", type: "url", placeholder: "linkedin.com/in/…" },
      { name: "city", label: "City", maxLength: 80 },
      { name: "notes", label: "Notes", type: "textarea", rows: 3, maxLength: 4000, wide: true },
    ],
    views: [
      { value: "", label: "All mentors" },
      { value: "active", label: "Mentoring now", test: isMentoring },
      { value: "idle", label: "Not mentoring now", test: (e) => !isMentoring(e) },
      { value: "unlisted", label: "Added from startup pages", test: (e) => !e.listed },
    ],
    tiles: (entries) => [
      { view: "", label: "Mentors", icon: UsersRound, value: entries.length, hint: `${entries.filter((e) => e.listed).length} with a profile` },
      { view: "active", label: "Mentoring now", icon: UserRoundCheck, value: entries.filter(isMentoring).length, hint: `Guiding ${plural(startupCount(entries, (s) => s.status !== "Completed"), "startup")}` },
      { view: "idle", label: "Not mentoring now", icon: UserRoundSearch, value: entries.filter((e) => !isMentoring(e)).length, hint: "Available to assign" },
      { view: "unlisted", label: "Added from startup pages", icon: UserPlus, value: entries.filter((e) => !e.listed).length, hint: "No directory profile yet" },
    ],
    search: ["name", "organisation", "expertise", "email", "city", "notes"],
    chip: (link) => ({
      meta: link.status === "Completed" ? "Completed" : null,
      title: `${link.status || "Active"}${link.assigned_on ? ` · assigned ${formatDate(link.assigned_on)}` : ""}`,
    }),
    columns: [
      { key: "expertise", header: "Expertise", render: (e) => (e.expertise ? <span className="clamp-2">{e.expertise}</span> : <span className="muted">—</span>) },
    ],
    contact: (e) => ({ email: e.email, phone: e.phone, link: e.linkedin, linkLabel: "LinkedIn" }),
    csv: [
      { key: "organisation", label: "Organisation / designation" },
      { key: "expertise", label: "Areas of expertise" },
      { key: "email", label: "Email" },
      { key: "phone", label: "Phone" },
      { key: "linkedin", label: "LinkedIn" },
      { key: "city", label: "City" },
      { key: "startups", label: "Mentoring", value: (e) => e.startups.filter((s) => s.status !== "Completed").map((s) => s.startup_name).join("; ") },
      { key: "past", label: "Mentored before", value: (e) => e.startups.filter((s) => s.status === "Completed").map((s) => s.startup_name).join("; ") },
      { key: "notes", label: "Notes" },
    ],
  },
  investors: {
    title: "Investors",
    singular: "Investor",
    noun: "investor",
    endpoint: "/api/admin/directory/investors",
    icon: HandCoins,
    description: "Investors in your network, and what each has put into AIC startups.",
    emptyText: "Add investors here, or record an investment on a pre-incubated startup's Investors tab: every investor recorded there is listed here automatically.",
    linkedHeading: "Invested in",
    fields: [
      { name: "name", label: "Investor / fund name", required: true, maxLength: 150 },
      { name: "investor_type", label: "Investor type", type: "select", options: options.investorTypes },
      { name: "contact_person", label: "Contact person", maxLength: 120 },
      { name: "website", label: "Website / LinkedIn", type: "url", placeholder: "fund.com" },
      { name: "email", label: "Email", type: "email" },
      { name: "phone", label: "Phone", type: "tel" },
      { name: "sector_focus", label: "Sector focus", maxLength: 300, placeholder: "e.g. Fintech, Deep tech, Agritech" },
      { name: "ticket_size", label: "Typical ticket size", maxLength: 100, placeholder: "e.g. ₹25 lakh – ₹1 crore" },
      { name: "notes", label: "Notes", type: "textarea", rows: 3, maxLength: 4000, wide: true },
    ],
    views: [
      { value: "", label: "All investors" },
      { value: "invested", label: "Invested in a startup", test: (e) => e.startups.length > 0 },
      { value: "prospect", label: "Not invested yet", test: (e) => e.startups.length === 0 },
      { value: "unlisted", label: "Added from startup pages", test: (e) => !e.listed },
    ],
    tiles: (entries) => {
      const investments = entries.reduce((n, e) => n + e.startups.length, 0);
      return [
        { view: "", label: "Investors", icon: UsersRound, value: entries.length, hint: `${entries.filter((e) => e.startups.length === 0).length} not invested yet` },
        { view: null, label: "Total invested", icon: Coins, value: formatAmount(entries.reduce((n, e) => n + invested(e), 0)) || "₹0", hint: plural(investments, "investment") },
        { view: null, label: "Startups funded", icon: Rocket, value: startupCount(entries), hint: "Across pre-incubation and incubation" },
        { view: "unlisted", label: "Added from startup pages", icon: UserPlus, value: entries.filter((e) => !e.listed).length, hint: "No directory profile yet" },
      ];
    },
    search: ["name", "investor_type", "contact_person", "sector_focus", "email", "notes"],
    chip: (link) => ({
      meta: formatAmount(link.amount) || null,
      title: [link.instrument, link.invested_on && `invested ${formatDate(link.invested_on)}`].filter(Boolean).join(" · ") || undefined,
    }),
    columns: [
      {
        key: "sector_focus",
        header: "Focus",
        render: (e) =>
          e.sector_focus || e.ticket_size ? (
            <div>
              {e.sector_focus && <span className="clamp-2">{e.sector_focus}</span>}
              {e.ticket_size && <div className="table__secondary">Ticket {e.ticket_size}</div>}
            </div>
          ) : (
            <span className="muted">—</span>
          ),
      },
      { key: "total", header: "Invested", numeric: true, className: "nowrap tabular", sortValue: invested, render: (e) => (invested(e) ? formatAmount(invested(e)) : <span className="muted">—</span>) },
    ],
    contact: (e) => ({ person: e.contact_person, email: e.email, phone: e.phone, link: e.website, linkLabel: "Website" }),
    csv: [
      { key: "investor_type", label: "Investor type" },
      { key: "contact_person", label: "Contact person" },
      { key: "email", label: "Email" },
      { key: "phone", label: "Phone" },
      { key: "website", label: "Website / LinkedIn" },
      { key: "sector_focus", label: "Sector focus" },
      { key: "ticket_size", label: "Typical ticket size" },
      { key: "startups", label: "Invested in", value: (e) => e.startups.map((s) => `${s.startup_name}${s.amount ? ` (${s.amount})` : ""}`).join("; ") },
      { key: "total", label: "Total invested (₹)", value: (e) => invested(e) || "" },
      { key: "notes", label: "Notes" },
    ],
  },
};

function StartupChips({ kind, links, limit }) {
  const config = KINDS[kind];
  if (!links.length) return <span className="muted">—</span>;
  const shown = limit ? links.slice(0, limit) : links;
  return (
    <ul className="startup-chips">
      {shown.map((link) => {
        const { meta, title } = config.chip(link);
        const done = kind === "mentors" && link.status === "Completed";
        return (
          <li key={link.link_id}>
            <Link to={startupPath(link, kind)} className={`startup-chip ${done ? "is-done" : ""}`} title={title}>
              <span className="startup-chip__name">{link.startup_name}</span>
              {meta && <span className="startup-chip__meta">{meta}</span>}
            </Link>
          </li>
        );
      })}
      {links.length > shown.length && <li className="startup-chips__more">+{links.length - shown.length} more</li>}
    </ul>
  );
}

function ContactCell({ person, email, phone, link, linkLabel }) {
  const url = safeUrl(link);
  if (!person && !email && !phone && !url) return <span className="muted">—</span>;
  return (
    <div className="contact-cell">
      {person && <span>{person}</span>}
      {email && (
        // Allow a line break only after the "@", never mid-word.
        <a href={`mailto:${email}`}>
          {email.slice(0, email.indexOf("@") + 1)}
          <wbr />
          {email.slice(email.indexOf("@") + 1)}
        </a>
      )}
      {phone && <span className="table__secondary">{phone}</span>}
      {url && (
        <a href={url} target="_blank" rel="noreferrer" className="meta-link">
          {linkLabel}
          <ExternalLink aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

const entryKey = (entry) => entry.id ?? `assigned:${entry.name.toLowerCase()}`;

export function DirectoryPage({ kind }) {
  const config = KINDS[kind];
  const { data, error, loading, reload, setData } = useApi(config.endpoint);
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [view, setView] = useState("");
  const [type, setType] = useState("");
  const [editing, setEditing] = useState(null); // null | { entry, mode: "new" | "add" | "edit" }
  const [deleting, setDeleting] = useState(null);

  const entries = data || [];
  const viewTest = config.views.find((v) => v.value === view)?.test;
  const q = query.trim().toLowerCase();
  const rows = entries.filter(
    (e) =>
      (!viewTest || viewTest(e)) &&
      (!type || e.investor_type === type) &&
      (!q || config.search.some((key) => String(e[key] || "").toLowerCase().includes(q)) || e.startups.some((s) => s.startup_name.toLowerCase().includes(q))),
  );
  // Tiles with a `view` filter the list; `view: null` tiles are plain totals.
  const tiles = config.tiles(entries).map((tile) =>
    tile.view === null ? tile : { ...tile, active: view === tile.view, onClick: () => setView((current) => (current === tile.view ? "" : tile.view)) },
  );

  const open = (entry) => setEditing({ entry, mode: entry.listed ? "edit" : "add" });

  const columns = [
    {
      key: "name",
      header: config.singular,
      render: (e) => (
        <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
          <Avatar name={e.name} />
          <div>
            <button type="button" className="table__primary table-link link-reset" onClick={() => open(e)}>
              {e.name}
            </button>
            <div className="table__secondary">{kind === "mentors" ? e.organisation : e.investor_type}</div>
            {!e.listed && (
              <span className="directory__unlisted">
                <Badge tone="orange">From startup pages</Badge>
              </span>
            )}
          </div>
        </div>
      ),
    },
    ...config.columns.slice(0, 1),
    {
      key: "startups",
      header: config.linkedHeading,
      sortValue: (e) => e.startups.length || "",
      render: (e) => <StartupChips kind={kind} links={e.startups} limit={MAX_CHIPS} />,
    },
    ...config.columns.slice(1),
    { key: "contact", header: "Contact", sortable: false, render: (e) => <ContactCell {...config.contact(e)} /> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      sortable: false,
      className: "nowrap",
      render: (e) =>
        e.listed ? (
          <>
            <Button size="sm" variant="ghost" iconOnly icon={Pencil} onClick={() => open(e)}>
              Edit {e.name}
            </Button>
            <Button size="sm" variant="danger-ghost" iconOnly icon={Trash2} onClick={() => setDeleting(e)}>
              Remove {e.name} from the directory
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" icon={UserPlus} onClick={() => open(e)}>
            Add profile
          </Button>
        ),
    },
  ];

  const save = async ({ values }) => {
    const { entry, mode } = editing;
    const saved = await api(mode === "edit" ? `${config.endpoint}/${entry.id}` : config.endpoint, { method: mode === "edit" ? "PATCH" : "POST", json: values });
    const savedKey = saved.name.toLowerCase();
    // The saved entry replaces its old row and absorbs any row listed under the same name.
    setData((list) =>
      [...(list || []).filter((e) => !(mode === "edit" && e.id === entry.id) && e.name.toLowerCase() !== savedKey && !(mode === "add" && e.name.toLowerCase() === entry.name.toLowerCase())), saved].sort(
        (a, b) => a.name.localeCompare(b.name),
      ),
    );
    if (mode === "edit") toast.success(saved.renamed ? `Saved. The name was updated on ${plural(saved.renamed, "startup assignment")}.` : "Changes saved.");
    else toast.success(`${saved.name} added to the directory.`);
    setEditing(null);
  };

  const exportCsv = () =>
    downloadCsv(`${kind}-${todayIso()}.csv`, [{ key: "name", label: config.singular }, ...config.csv, { key: "listed", label: "In directory", value: (e) => (e.listed ? "Yes" : "No") }], rows);

  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <LoadingBlock label={`Loading ${kind}…`} />;

  const Icon = config.icon;
  const editingEntry = editing?.entry;
  return (
    <>
      <PageHeader
        title={config.title}
        description={config.description}
        actions={
          <>
            <Button icon={Download} onClick={exportCsv} disabled={!rows.length}>
              Export CSV
            </Button>
            <Button variant="primary" icon={Plus} onClick={() => setEditing({ entry: { name: "", startups: [] }, mode: "new" })}>
              Add {config.noun}
            </Button>
          </>
        }
      />

      {entries.length > 0 && <SummaryTiles tiles={tiles} label={`${config.title} summary`} />}

      <Card bodyClassName={null}>
        {entries.length > 0 && (
          <div className="toolbar">
            <div className="input-with-icon">
              <Search aria-hidden="true" />
              <input
                type="search"
                className="input"
                placeholder={`Search ${kind} or startups`}
                aria-label={`Search ${kind}`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select className="select" aria-label="Show" value={view} onChange={(e) => setView(e.target.value)}>
              {config.views.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </select>
            {kind === "investors" && (
              <select className="select" aria-label="Filter by investor type" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">All investor types</option>
                {options.investorTypes.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            )}
            <span className="toolbar__spacer" />
            <span className="muted tabular">{rows.length} shown</span>
          </div>
        )}
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={entryKey}
          caption={config.title}
          initialSort={{ key: "name", dir: "asc" }}
          empty={
            entries.length === 0 ? (
              <EmptyState
                icon={Icon}
                title={`No ${kind} yet`}
                action={
                  <Button variant="primary" icon={Plus} onClick={() => setEditing({ entry: { name: "", startups: [] }, mode: "new" })}>
                    Add {config.noun}
                  </Button>
                }
              >
                {config.emptyText}
              </EmptyState>
            ) : (
              <EmptyState icon={SearchX} title="No matches">
                Try a different search or filter.
              </EmptyState>
            )
          }
        />
      </Card>

      {editing && (
        <ResourceDialog
          title={editing.mode === "new" ? `Add ${config.noun}` : editing.mode === "add" ? `Add ${editingEntry.name} to the directory` : `Edit ${editingEntry.name}`}
          submitLabel={editing.mode === "edit" ? "Save changes" : "Add to directory"}
          fields={config.fields}
          initial={editingEntry}
          intro={
            <>
              {editing.mode === "add" && (
                <Alert tone="info">
                  {editingEntry.name} was added on {plural(editingEntry.startups.length, "startup page")} but has no directory profile yet. The details below come from there.
                </Alert>
              )}
              {editingEntry.startups.length > 0 && (
                <div>
                  <h3 className="form-subheading">{config.linkedHeading}</h3>
                  <StartupChips kind={kind} links={editingEntry.startups} />
                  {editing.mode === "edit" && <p className="field__help">Renaming also updates the name on these startup pages.</p>}
                </div>
              )}
            </>
          }
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={deleting ? `Remove ${deleting.name} from the directory?` : ""}
        description={
          deleting?.startups.length
            ? `Their profile is deleted. They stay on ${plural(deleting.startups.length, "startup page")}, so they'll still be listed here as added from startup pages.`
            : "Their profile is permanently deleted."
        }
        confirmLabel="Remove"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`${config.endpoint}/${deleting.id}`, { method: "DELETE" });
            if (deleting.startups.length) reload();
            else setData((list) => list.filter((e) => e.id !== deleting.id));
            toast.success(`${deleting.name} removed from the directory.`);
          } catch (err) {
            toast.error(err.message);
            throw err;
          }
        }}
      />
    </>
  );
}
