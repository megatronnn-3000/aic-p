import { BadgeCheck, CircleX, Download, FilePen, Hourglass, IndianRupee, Inbox, Pencil, Plus, ReceiptText, Search, SearchX, Send, Trash2, Wallet } from "lucide-react";
import { useState } from "react";
import { NavLink, useOutletContext } from "react-router-dom";
import { DataTable } from "../../components/DataTable";
import { ConfirmDialog } from "../../components/Dialog";
import { ResourceDialog } from "../../components/ResourceDialog";
import { SummaryTiles } from "../../components/SummaryTiles";
import { Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader } from "../../components/ui";
import { api, downloadFile, formDataFrom, upload } from "../../lib/api";
import { downloadCsv } from "../../lib/csv";
import { financialYear, financialYearLabel, formatAmount, formatDate, plural, todayIso } from "../../lib/format";
import options from "../../lib/options";
import { useToast } from "../../lib/toast-context";
import { useApi } from "../../lib/useApi";

const FILE_KINDS = ["pdf", "image", "word", "excel"];
const sum = (rows) => rows.reduce((total, row) => total + (Number(row.amount) || 0), 0);
const amountOrDash = (value) => formatAmount(value) || <span className="muted">—</span>;

// Mirror BILL_FIELDS / NOTESHEET_FIELDS / FINANCE_FILES in backend/aic/forms.py.
const KINDS = {
  bills: {
    title: "Bills",
    noun: "bill",
    path: "/admin/finance/bills",
    endpoint: "/api/admin/finance/bills",
    description: "Vendor invoices and where each one stands: awaiting approval, approved, or paid.",
    titleKey: "vendor",
    titleLabel: "Vendor / payee",
    numberKey: "bill_number",
    numberLabel: "Bill no.",
    dateKey: "bill_date",
    dateLabel: "Bill date",
    statuses: options.billStatuses,
    tone: { Pending: "amber", Approved: "blue", Paid: "green", Rejected: "red" },
    defaults: () => ({ status: "Pending", bill_date: todayIso() }),
    emptyText: "Record each vendor invoice with its scanned copy, then track it through approval and payment.",
    fields: [
      { name: "vendor", label: "Vendor / payee", required: true, maxLength: 150, wide: true },
      { name: "bill_number", label: "Bill / invoice no.", maxLength: 60 },
      { name: "bill_date", label: "Bill date", type: "date" },
      { name: "amount", label: "Amount (₹)", type: "amount", required: true, inputMode: "decimal", placeholder: "e.g. 45000" },
      { name: "head", label: "Expense head", type: "select", options: options.financeHeads },
      { name: "status", label: "Status", type: "select", required: true, options: options.billStatuses },
      { name: "paid_on", label: "Paid on", type: "date", showIf: (v) => v.status === "Paid" },
      { name: "payment_reference", label: "Payment reference", maxLength: 100, placeholder: "UTR / cheque no.", showIf: (v) => v.status === "Paid" },
      { name: "description", label: "Purpose", type: "textarea", rows: 2, maxLength: 4000, wide: true, placeholder: "What was bought or which service was used" },
      { name: "attachment", label: "Scanned bill", type: "file", kinds: FILE_KINDS },
      { name: "notes", label: "Notes", type: "textarea", rows: 2, maxLength: 4000, wide: true },
    ],
    // Marking a bill paid fills in today's date (staff can change it).
    derive: (next, name) => (name === "status" && next.status === "Paid" && !next.paid_on ? { ...next, paid_on: todayIso() } : next),
    tiles: (rows, by) => [
      { status: "Pending", label: "Awaiting approval", icon: Hourglass, value: formatAmount(sum(by.Pending)) || "₹0", hint: plural(by.Pending.length, "bill") },
      { status: "Approved", label: "Approved, to pay", icon: BadgeCheck, value: formatAmount(sum(by.Approved)) || "₹0", hint: plural(by.Approved.length, "bill") },
      { status: "Paid", label: "Paid", icon: Wallet, value: formatAmount(sum(by.Paid)) || "₹0", hint: plural(by.Paid.length, "bill") },
      {
        status: "",
        label: "Total billed",
        icon: IndianRupee,
        value: formatAmount(sum(rows.filter((r) => r.status !== "Rejected"))) || "₹0",
        hint: `${plural(rows.length, "bill")}${by.Rejected.length ? ` · ${by.Rejected.length} rejected not counted` : ""}`,
      },
    ],
    extraColumns: [{ key: "paid_on", header: "Paid on", className: "nowrap", render: (row) => formatDate(row.paid_on) || <span className="muted">—</span> }],
    extraCsv: [
      { key: "paid_on", label: "Paid on" },
      { key: "payment_reference", label: "Payment reference" },
    ],
  },
  notesheets: {
    title: "Notesheets",
    noun: "notesheet",
    path: "/admin/finance/notesheets",
    endpoint: "/api/admin/finance/notesheets",
    description: "Internal approval requests for spending, from draft to the approving authority's decision.",
    titleKey: "subject",
    titleLabel: "Subject",
    numberKey: "reference_number",
    numberLabel: "No.",
    dateKey: "notesheet_date",
    dateLabel: "Date",
    statuses: options.notesheetStatuses,
    tone: { Draft: "neutral", Submitted: "amber", Approved: "green", Rejected: "red" },
    defaults: () => ({ status: "Draft", notesheet_date: todayIso() }),
    emptyText: "Record each notesheet raised for approval, with its scanned copy and the approving authority's decision.",
    fields: [
      { name: "subject", label: "Subject", required: true, maxLength: 200, wide: true, placeholder: "e.g. Venue and catering for Demo Day 2026" },
      { name: "reference_number", label: "Notesheet no.", maxLength: 60 },
      { name: "notesheet_date", label: "Date", type: "date" },
      { name: "amount", label: "Amount (₹)", type: "amount", inputMode: "decimal", placeholder: "e.g. 120000" },
      { name: "head", label: "Expense head", type: "select", options: options.financeHeads },
      { name: "raised_by", label: "Raised by", maxLength: 120 },
      { name: "approving_authority", label: "Approving authority", maxLength: 120, placeholder: "e.g. Director, AIC MUJ" },
      { name: "status", label: "Status", type: "select", required: true, options: options.notesheetStatuses },
      { name: "decided_on", label: "Approved / rejected on", type: "date", showIf: (v) => v.status === "Approved" || v.status === "Rejected" },
      { name: "description", label: "Details", type: "textarea", rows: 3, maxLength: 4000, wide: true },
      { name: "attachment", label: "Scanned notesheet", type: "file", kinds: FILE_KINDS },
      { name: "notes", label: "Notes", type: "textarea", rows: 2, maxLength: 4000, wide: true },
    ],
    derive: (next, name) =>
      name === "status" && (next.status === "Approved" || next.status === "Rejected") && !next.decided_on ? { ...next, decided_on: todayIso() } : next,
    tiles: (rows, by) => [
      { status: "Draft", label: "Drafts", icon: FilePen, value: by.Draft.length, hint: formatAmount(sum(by.Draft)) || "No amount" },
      { status: "Submitted", label: "Awaiting approval", icon: Send, value: by.Submitted.length, hint: formatAmount(sum(by.Submitted)) || "No amount" },
      { status: "Approved", label: "Approved", icon: BadgeCheck, value: by.Approved.length, hint: formatAmount(sum(by.Approved)) || "No amount" },
      { status: "Rejected", label: "Rejected", icon: CircleX, value: by.Rejected.length, hint: formatAmount(sum(by.Rejected)) || "No amount" },
    ],
    extraColumns: [
      { key: "raised_by", header: "Raised by", render: (row) => row.raised_by || <span className="muted">—</span> },
      { key: "decided_on", header: "Decided on", className: "nowrap", render: (row) => formatDate(row.decided_on) || <span className="muted">—</span> },
    ],
    extraCsv: [
      { key: "raised_by", label: "Raised by" },
      { key: "approving_authority", label: "Approving authority" },
      { key: "decided_on", label: "Approved / rejected on" },
    ],
  },
};

export function FinancePage({ kind }) {
  const config = KINDS[kind];
  const { data, error, loading, reload, setData } = useApi(config.endpoint);
  const { refreshCounts } = useOutletContext() || {};
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [year, setYear] = useState("");
  const [head, setHead] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState(null); // null | "new" | entry
  const [deleting, setDeleting] = useState(null);

  const entries = data || [];
  const years = [...new Set([financialYear(todayIso()), ...entries.map((e) => financialYear(e[config.dateKey]))].filter(Boolean))].sort((a, b) => b - a);

  // Totals follow the search, year and head filters, but not the status filter (the tiles are per status).
  const q = query.trim().toLowerCase();
  const scoped = entries.filter(
    (e) =>
      (!year || String(financialYear(e[config.dateKey])) === year) &&
      (!head || e.head === head) &&
      (!q || [config.titleKey, config.numberKey, "description", "notes", "raised_by", "payment_reference"].some((key) => String(e[key] || "").toLowerCase().includes(q))),
  );
  const rows = scoped.filter((e) => !status || e.status === status);
  const byStatus = Object.fromEntries(config.statuses.map((s) => [s, scoped.filter((e) => e.status === s)]));
  const tiles = config.tiles(scoped, byStatus).map((tile) => ({
    ...tile,
    active: status === tile.status,
    onClick: () => setStatus((current) => (current === tile.status ? "" : tile.status)),
  }));

  const columns = [
    {
      key: config.titleKey,
      header: config.titleLabel,
      render: (row) => (
        <div>
          <button type="button" className="table__primary table-link link-reset" onClick={() => setEditing(row)}>
            {row[config.titleKey]}
          </button>
          {row[config.numberKey] && (
            <div className="table__secondary">
              {config.numberLabel} {row[config.numberKey]}
            </div>
          )}
        </div>
      ),
    },
    { key: config.dateKey, header: config.dateLabel, className: "nowrap", render: (row) => formatDate(row[config.dateKey]) || <span className="muted">—</span> },
    { key: "head", header: "Head", render: (row) => row.head || <span className="muted">—</span> },
    { key: "amount", header: "Amount", numeric: true, className: "nowrap tabular", sortValue: (row) => (row.amount === "" ? "" : Number(row.amount)), render: (row) => amountOrDash(row.amount) },
    {
      key: "status",
      header: "Status",
      sortValue: (row) => config.statuses.indexOf(row.status),
      render: (row) => (
        <Badge tone={config.tone[row.status] || "neutral"} dot>
          {row.status}
        </Badge>
      ),
    },
    ...config.extraColumns,
    {
      key: "attachment",
      header: "File",
      sortable: false,
      render: (row) => {
        const file = row.files?.attachment;
        return file ? (
          <Button size="sm" variant="ghost" iconOnly icon={Download} onClick={() => downloadFile(`/api/admin/files/${file.id}`, file.original_name).catch((err) => toast.error(err.message))}>
            Download {file.original_name}
          </Button>
        ) : (
          <span className="muted">—</span>
        );
      },
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      sortable: false,
      className: "nowrap",
      render: (row) => (
        <>
          <Button size="sm" variant="ghost" iconOnly icon={Pencil} onClick={() => setEditing(row)}>
            Edit {row[config.titleKey]}
          </Button>
          <Button size="sm" variant="danger-ghost" iconOnly icon={Trash2} onClick={() => setDeleting(row)}>
            Delete {row[config.titleKey]}
          </Button>
        </>
      ),
    },
  ];

  const save = async ({ values, files, remove }) => {
    const existing = editing === "new" ? null : editing;
    const saved = await upload(existing ? `${config.endpoint}/${existing.id}` : config.endpoint, formDataFrom(values, files, remove), {
      method: existing ? "PATCH" : "POST",
    });
    setData((list) => (existing ? (list || []).map((e) => (e.id === saved.id ? saved : e)) : [saved, ...(list || [])]));
    refreshCounts?.();
    toast.success(existing ? "Changes saved." : `${config.noun[0].toUpperCase()}${config.noun.slice(1)} added.`);
    setEditing(null);
  };

  const exportCsv = () =>
    downloadCsv(
      `${kind}-${year ? financialYearLabel(Number(year)).replace(/\W+/g, "-").toLowerCase() : "all"}-${todayIso()}.csv`.replace(/-+/g, "-"),
      [
        { key: config.titleKey, label: config.titleLabel },
        { key: config.numberKey, label: config.numberLabel },
        { key: config.dateKey, label: config.dateLabel },
        { key: "head", label: "Expense head" },
        { key: "amount", label: "Amount (₹)" },
        { key: "status", label: "Status" },
        ...config.extraCsv,
        { key: "description", label: kind === "bills" ? "Purpose" : "Details" },
        { key: "notes", label: "Notes" },
      ],
      rows,
    );

  const anyFilter = q || year || head || status;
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
            <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>
              Add {config.noun}
            </Button>
          </>
        }
      />

      {entries.length > 0 && <SummaryTiles tiles={tiles} label={`${config.title} by status`} />}

      <Card bodyClassName={null}>
        <nav className="tabs" aria-label="Finance sections">
          {Object.entries(KINDS).map(([key, section]) => (
            <NavLink key={key} to={section.path} className="tab">
              {section.title}
            </NavLink>
          ))}
        </nav>
        <div className="toolbar">
          <div className="input-with-icon">
            <Search aria-hidden="true" />
            <input type="search" className="input" placeholder="Search" aria-label={`Search ${kind}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <select className="select" aria-label="Financial year" value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">All financial years</option>
            {years.map((start) => (
              <option key={start} value={String(start)}>
                {financialYearLabel(start)}
              </option>
            ))}
          </select>
          <select className="select" aria-label="Filter by expense head" value={head} onChange={(e) => setHead(e.target.value)}>
            <option value="">All heads</option>
            {options.financeHeads.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
          <select className="select" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {config.statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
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
            caption={config.title}
            initialSort={{ key: config.dateKey, dir: "desc" }}
            empty={
              entries.length === 0 ? (
                <EmptyState
                  icon={kind === "bills" ? ReceiptText : Inbox}
                  title={`No ${kind} yet`}
                  action={
                    <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>
                      Add {config.noun}
                    </Button>
                  }
                >
                  {config.emptyText}
                </EmptyState>
              ) : (
                <EmptyState icon={SearchX} title="No matches">
                  {anyFilter ? "Try a different search, year, head or status." : null}
                </EmptyState>
              )
            }
          />
        )}
      </Card>

      {editing && (
        <ResourceDialog
          title={editing === "new" ? `Add ${config.noun}` : `Edit ${config.noun}`}
          description={editing === "new" ? undefined : editing[config.titleKey]}
          submitLabel={editing === "new" ? `Add ${config.noun}` : "Save changes"}
          fields={config.fields}
          initial={editing === "new" ? config.defaults() : editing}
          currentFiles={editing === "new" ? undefined : editing.files}
          derive={config.derive}
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete “${deleting[config.titleKey]}”?` : ""}
        description={`The ${config.noun} and its scanned copy are permanently deleted.`}
        confirmLabel="Delete"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`${config.endpoint}/${deleting.id}`, { method: "DELETE" });
            setData((list) => list.filter((e) => e.id !== deleting.id));
            refreshCounts?.();
            toast.success(`${config.noun[0].toUpperCase()}${config.noun.slice(1)} deleted.`);
          } catch (err) {
            toast.error(err.message);
            throw err;
          }
        }}
      />
    </>
  );
}
