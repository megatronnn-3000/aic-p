// Monthly reviews: shared labels and helpers. Fields mirror REVIEW_UPDATE_FIELDS /
// REVIEW_STAFF_FIELDS in backend/aic/forms.py.
import { formatAmount } from "./format";
import options from "./options";

const monthFormat = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });
const shortMonthFormat = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric" });

/** "YYYY-MM" for a Date (local time). */
export function periodOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function currentPeriod(now = new Date()) {
  return periodOf(now);
}

/** The month before `period` (or before this month). */
export function previousPeriod(period = currentPeriod()) {
  const [year, month] = period.split("-").map(Number);
  return periodOf(new Date(year, month - 2, 1));
}

/** "2026-11" → "November 2026" (or "Nov 2026" with `short`). */
export function formatPeriod(period, short = false) {
  const match = /^(\d{4})-(\d{2})$/.exec(period || "");
  if (!match) return period || "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
  return (short ? shortMonthFormat : monthFormat).format(date);
}

/** The last `count` months, newest first, starting from this month. */
export function recentPeriods(count = 12, now = new Date()) {
  return Array.from({ length: count }, (_, i) => periodOf(new Date(now.getFullYear(), now.getMonth() - i, 1)));
}

export const REVIEW_STATUS = {
  Requested: { label: "Awaiting startup", tone: "amber" },
  Submitted: { label: "To review", tone: "blue" },
  Reviewed: { label: "Reviewed", tone: "green" },
};

export const HEALTH_TONE = { "On track": "green", "Needs attention": "amber", "At risk": "red" };

const count = (value) => (value === "" || value == null ? "" : Number(value).toLocaleString("en-IN"));

/** The figures a startup reports, in display order. */
export const REVIEW_METRICS = [
  { name: "revenue", label: "Revenue this month", short: "Revenue", format: formatAmount },
  { name: "customers", label: "Paying customers / active users", short: "Customers", format: count },
  { name: "team_size", label: "Team size (full-time)", short: "Team", format: count },
  { name: "funds_raised_total", label: "Total funds raised to date", short: "Raised to date", format: formatAmount },
  { name: "runway_months", label: "Runway", short: "Runway", format: (v) => (v === "" || v == null ? "" : `${count(v)} mo`) },
];

/** The written answers, in display order. */
export const REVIEW_SECTIONS = [
  { name: "highlights", label: "Highlights and milestones" },
  { name: "challenges", label: "Challenges" },
  { name: "next_goals", label: "Goals for next month" },
  { name: "help_needed", label: "Help needed from AIC" },
  { name: "aic_feedback", label: "Feedback for AIC" },
];

/** Public form fields (the startup's side). `stage` options come from the API. */
export const REVIEW_FORM_SECTIONS = [
  {
    title: "Key numbers",
    description: "Figures for the month. Leave a box empty if it doesn't apply.",
    fields: [
      { name: "revenue", label: "Revenue this month (₹)", type: "amount", placeholder: "e.g. 120000" },
      { name: "customers", label: "Paying customers / active users", type: "amount", placeholder: "e.g. 40" },
      { name: "team_size", label: "Team size (full-time)", type: "amount", placeholder: "e.g. 6" },
      { name: "funds_raised_total", label: "Total funds raised to date (₹)", type: "amount", placeholder: "e.g. 2500000", help: "Everything raised so far, not just this month." },
      { name: "runway_months", label: "Runway (months)", type: "amount", placeholder: "e.g. 9", help: "How long your cash lasts at the current spend." },
      { name: "stage", label: "Current stage", type: "select" },
    ],
  },
  {
    title: "How the month went",
    fields: [
      { name: "highlights", label: "Highlights and milestones this month", type: "textarea", required: true, placeholder: "Launches, customers won, partnerships, awards, hires…" },
      { name: "challenges", label: "Challenges", type: "textarea", placeholder: "What slowed you down?" },
      { name: "next_goals", label: "Goals for next month", type: "textarea", required: true, placeholder: "Two or three concrete goals we can check on next month." },
    ],
  },
  {
    title: "Support from AIC",
    fields: [
      { name: "help_areas", label: "Where AIC can help", type: "multi", options: options.reviewHelpAreas },
      { name: "help_needed", label: "Details of the help you need", type: "textarea", placeholder: "e.g. an introduction to a climate-focused angel investor" },
      { name: "aic_rating", label: "How useful was AIC's support this month?", type: "rating", help: "1 = not useful, 5 = very useful" },
      { name: "aic_feedback", label: "Feedback for AIC", type: "textarea" },
    ],
  },
  {
    title: "Attachments and sign-off",
    fields: [
      { name: "attachments", label: "Attachments", type: "file", help: "Optional: MIS report, updated pitch deck, photos." },
      { name: "submitted_by", label: "Your name", required: true, maxLength: 120 },
    ],
  },
];

/** Profile fields an update can be copied into, per owner type ("Apply to profile"). */
export const PROFILE_TARGETS = {
  preincubation: [
    { name: "team_size", label: "Full-time employees", format: count },
    { name: "stage", label: "Stage of startup", format: (v) => v },
  ],
  startup: [
    { name: "team_size", label: "Number of employees", format: count },
    { name: "revenue", label: "Revenue", format: formatAmount },
    { name: "funds_raised_total", label: "Investment raised", format: formatAmount },
    { name: "stage", label: "Business stage", format: (v) => v },
  ],
};

/** Percentage change between two reported numbers, or null when it can't be worked out. */
export function change(current, previous) {
  if (current === "" || previous === "" || current == null || previous == null) return null;
  const a = Number(current);
  const b = Number(previous);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  if (b === 0) return a === 0 ? 0 : null;
  return Math.round(((a - b) / b) * 100);
}

/** Copy a startup's form link (falls back to a prompt where the clipboard is blocked). */
export async function copyLink(link, toast) {
  try {
    await navigator.clipboard.writeText(link);
    toast.success("Link copied. Anyone with it can open this startup's form, so share it only with the startup.");
  } catch {
    window.prompt("Copy the link to the startup's form:", link);
  }
}
