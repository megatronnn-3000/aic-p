# AIC MUJ Incubation Portal

The application and program-management portal for **AIC MUJ Incubation Foundation, Manipal University Jaipur**.

- **Public site** (`/`): applicants choose a program — Pre-Incubation, Incubation or Internship — and complete a step-by-step application, then receive a reference number and receipt. Visitors can also send an enquiry.
- **Staff workspace** (`/admin`): review applications, schedule pitches, score startups (single and multi-evaluator sheets, combined report, leaderboard), track cohorts and graduates, run monthly reviews of every startup in a program, email announcements to startups, keep incubated-startup records with documents, keep a mentor and investor directory, list corporate partners, track bills and notesheets, and log enquiries, events, MoUs, AIM, SISFS, coworking and facility records.

| Part | Stack | Hosted on |
| --- | --- | --- |
| Frontend | React 19, React Router 7, Vite 8, Lucide icons | Netlify |
| API | Flask 3, SQLAlchemy Core (SQLite or PostgreSQL) | Render |

```
backend/
  app.py               entry point (gunicorn app:app)
  gunicorn.conf.py     production server settings (picked up automatically)
  aic/                 the API package
    config.py          all settings come from environment variables
    db.py              schema (works on SQLite and PostgreSQL)
    legacy.py          one-time upgrade of databases created by the old app
    forms.py           field specs + validation for every form
    options.json       choice lists shared with the frontend
    storage.py         file validation; local / database / S3 storage
    mailer.py          Brevo / Resend / SMTP / console email
    auth.py            staff sign-in (signed bearer tokens, rate limited)
    routes/            public, applications, startups, records, files, dashboard
  tests/               pytest suite (SQLite; PostgreSQL via TEST_DATABASE_URL)
src/
  public/              home page, application wizard, receipt
  admin/               staff workspace pages
  components/          shared UI (buttons, fields, dialogs, tables, …)
  lib/                 API client, auth, form schemas, formatting
  styles/              design tokens and styles
```

## Running locally

Requirements: Node 24 (see `.nvmrc`) and Python 3.12+.

**API**

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate          # Windows; use `source .venv/bin/activate` on macOS/Linux
pip install -r requirements-dev.txt
cp .env.example .env            # then set at least ADMIN_PASSWORD (and SECRET_KEY)
python app.py                   # http://127.0.0.1:5000
```

With no `DATABASE_URL`, the API uses `backend/startups.db` (SQLite) and stores uploads in `backend/uploads/`. Set `MAIL_PROVIDER=console` to log emails instead of sending them.

**Frontend**

```bash
npm install
npm run dev                     # http://localhost:5173 — /api is proxied to the Flask server
```

Sign in at `http://localhost:5173/admin/login` with `ADMIN_USERNAME` (default `admin`) and `ADMIN_PASSWORD`.

## Checks

```bash
npm run lint          # ESLint
npm test              # Vitest unit tests (form validation, CSV, helpers)
npm run build         # production build

cd backend
.venv/Scripts/python -m pytest                                              # SQLite
TEST_DATABASE_URL=postgresql://user@localhost:5432/aic_test .venv/Scripts/python -m pytest   # PostgreSQL
```

## Deploying

The frontend is a static site on **Netlify**; the API runs on **Render**. They are on different sites, so the frontend is built with the API's address (`VITE_API_URL`) and the API allows the frontend's address (`CORS_ORIGINS`). Staff sessions use bearer tokens rather than cookies, so the cross-site setup works in every browser.

### API on Render

Render's free tier has an **ephemeral disk** (it is wiped on every deploy and restart) and **blocks outbound SMTP**. So for production:

1. **Database** — create a free PostgreSQL database on a host that keeps data, e.g. [Neon](https://neon.tech) or [Supabase](https://supabase.com) (Render's own free Postgres is deleted after 30 days). Put its connection string in `DATABASE_URL`.
2. **Files** — with Postgres configured, uploads are stored in the database by default (`STORAGE_BACKEND=database`), so nothing else is needed. For large volumes, use an S3-compatible bucket instead (Cloudflare R2 has a free tier): set `STORAGE_BACKEND=s3` and the `S3_*` variables.
3. **Email** — create a free [Brevo](https://www.brevo.com) account, verify a sender address (an address on a domain you control gives the best deliverability), and set `MAIL_PROVIDER=brevo`, `BREVO_API_KEY`, `MAIL_FROM` and `ADMIN_NOTIFY_EMAIL`. [Resend](https://resend.com) also works (`MAIL_PROVIDER=resend`) if you can verify a domain.
4. **Service settings** — Root directory `backend`, build command `pip install -r requirements.txt`, start command `gunicorn app:app`.
5. **Environment variables** — at minimum `SECRET_KEY`, `ADMIN_PASSWORD`, `DATABASE_URL`, `CORS_ORIGINS` (the Netlify site's address, e.g. `https://<site>.netlify.app`), plus the email variables above. Every variable is described in [`backend/.env.example`](backend/.env.example). To let Netlify deploy previews call the API too, set `CORS_ORIGIN_REGEX`, e.g. `https://[a-z0-9-]+--<site>\.netlify\.app`.

The first start creates all tables automatically. Staff sign-in stays disabled until `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_HASH`) is set.

### Frontend on Netlify

[`netlify.toml`](netlify.toml) builds the site with `npm run build`, publishes `dist/`, serves `index.html` for client-side routes such as `/admin/login`, and sets caching and security headers.

1. **Site settings** — import the repository; the build settings come from `netlify.toml` (Node 24).
2. **Environment variables** — set `VITE_API_URL` to the Render service's URL, without a trailing slash (e.g. `https://<service>.onrender.com`). It is baked in at build time, so redeploy after changing it.
3. **Render** — add the Netlify address to the API's `CORS_ORIGINS` (see above). If you use a custom domain, list that too, and set `PORTAL_URL` so links emailed to startups use it.

Old links of the form `/?view=form` redirect to the Pre-Incubation application.

## Notes for maintainers

- **Choice lists** (sectors, stages, statuses, evaluation criteria) live in `backend/aic/options.json` and are imported by both the API validators and the React forms. Edit them in one place.
- **Field rules** are declared in `backend/aic/forms.py` and mirrored for instant feedback in `src/lib/formSchemas.js`; the API is always authoritative.
- **Statuses**: Pre-Incubation `Pending → Approved (in program) → Graduated` or `Rejected`; Incubation `Pending → Approved` or `Rejected`; Internship `Applied → Selected (current intern) → Completed` or `Rejected`. Incubated startups at the *Scaling* stage are listed as graduated.
- **Documents issued by AIC** (offer letters, certificates, agreements) are uploaded from the *Issued by AIC* tab of any application or incubated startup. They are stored apart from what the applicant submitted (`files.source = 'aic'`), are left out of “Download all”, and can be emailed to the applicant as an attachment (up to `MAX_EMAIL_ATTACHMENT_MB`, default 10 MB).
- **Mentors and investors** (`/admin/mentors`, `/admin/investors`) form a directory of profiles. Startups link to them *by name* through the Mentors / Investors tabs on a startup's page, so the directory also lists anyone assigned there without a profile ("From startup pages"). Renaming a profile renames it on those startup pages too; deleting a profile leaves the assignments in place.
- **Corporate partners** (`/admin/partners`) keep a logo and signed agreement each (`files.owner_type = 'partner'`). Agreements ending within 90 days, or already ended, are flagged as renewals due (inactive partners are ignored).
- **Finance** has two independent lists: bills (Pending → Approved → Paid, or Rejected) and notesheets (Draft → Submitted → Approved / Rejected), each with an optional scanned copy and filterable by Indian financial year (April–March). Pending bills and submitted notesheets show as sidebar badges. Expense heads and statuses are in `options.json`.
- **Email** is sent on submission (applicant + `ADMIN_NOTIFY_EMAIL`), on decisions (staff can untick “Email the applicant”) and when a pitch is scheduled.
- **Monthly reviews**: staff request an update for a month (one startup, or every pre-incubated and incubated startup at once from *Monthly reviews*). Each startup is emailed a signed link to `/review/<token>`, a form that needs no login. It can edit its answers until staff complete the review. Links point at `PORTAL_URL` when set, otherwise at the address staff are using. Without email configured, staff copy each link and send it themselves.
- **Announcements** (*Announcements* in the sidebar): email an event or notice to incubated, graduated and/or pre-incubation startups, optionally one sector only. Each startup gets its own copy addressed to its founder (no shared To/CC list); staff can preview the email and send a test to themselves first. Sending waits for the provider (Resend's batch API, 100 per call; Brevo and SMTP send each email) and every send is kept in a history with who received it and any addresses that failed. Free plans limit daily sends (Brevo about 300 a day, Resend about 100 a day).
- **Cold starts**: an idle API on Render's free tier takes up to about a minute to wake. The site warms it up when the home page loads and shows a “Connecting to the server…” notice during slow requests.
- **Existing SQLite databases** from the previous version are upgraded automatically on first start; the original file is copied to `startups.db.pre-upgrade-backup` and old tables are kept as `legacy_*`.
