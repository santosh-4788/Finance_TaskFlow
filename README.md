# OneTask

An internal, hierarchy-aware task management web app inspired by the simplicity of Microsoft To Do.
Managers assign tasks down the reporting line; assignees start, complete and submit them; managers review,
approve and dispose of them. Tasks can be one-time or genuinely recurring (every occurrence is its own task).

* **Frontend** – React + TypeScript + Vite + Tailwind CSS (`web/`)
* **Backend** – Node.js + TypeScript + Express REST API (`server/`)
* **Database** – PostgreSQL via Prisma (schema + SQL migrations in `server/prisma/`)
* **Auth** – server-side sessions (httpOnly cookie, hashed token in DB), bcrypt passwords, lockout, CSRF guard
* **Jobs** – in-process scheduler (node-cron): occurrence generation + reminders (+ optional e-mail)
* **Tests** – Vitest + Supertest against a real throw-away PostgreSQL (161 tests)

```
taskflow/
  server/   API, services (permissions, workflow, recurrence, reminders…), Prisma schema, tests
  web/      React app
  docs/     API.md, ARCHITECTURE.md
```

---------------------------------------------------------------------------------------------------

## 1. Quick start (development)

Requirements: **Node.js 20+** (developed on 24). You do **not** need to install PostgreSQL – the repo can run a real
PostgreSQL for you through the `embedded-postgres` package. (If you already have PostgreSQL, skip step 2 and just point
`DATABASE_URL` at it.)

```bash
# 1. install
cd server && npm install && cd ../web && npm install && cd ..

# 2. start a local PostgreSQL (leave this terminal open)  -> listens on :54329, database "taskflow"
cd server && npm run db:embedded

# 3. (new terminal) configure, create the schema, load sample data
cd server
cp .env.example .env            # Windows PowerShell: Copy-Item .env.example .env
npx prisma migrate deploy       # applies server/prisma/migrations
npm run db:seed                 # sample org + tasks  (use  npm run db:seed -- --bare  for just the admin account)

# 4. run the API (http://localhost:4000)
npm run dev

# 5. (new terminal) run the web app (http://localhost:5173 - Vite prints the actual port if 5173 is busy)
cd web && npm run dev
```

Open the web URL and sign in. **All seeded accounts use the password `Passw0rd!`** (development only):

| Account | Role | Reports to |
|---|---|---|
| `admin@taskflow.local` | Super Administrator | – |
| `anita.desai@taskflow.local` | Administrator (top of the org) | – |
| `ravi.kumar@taskflow.local` | Manager (Operations) | Anita |
| `meera.shah@taskflow.local` | Manager (Sales) | Anita |
| `priya.nair@taskflow.local`, `arjun.mehta@taskflow.local` | Employees | Ravi |
| `neha.iyer@taskflow.local`, `vikram.rao@taskflow.local` | Employees | Meera |
| `sunita.patel@taskflow.local` | Employee (HR) | Anita |

The seed creates tasks *through the real services* (one-time tasks in several lifecycle states, a daily and a monthly
recurring series, a draft), so every dashboard number comes from genuine rows.

Tip: press **N** anywhere to create a task. The Super Administrator manages people, hierarchy, departments, settings and the
audit log under **Settings**.

---------------------------------------------------------------------------------------------------

### Adding employees

Put people in `server/scripts/employees.json` (employee code, name, designation, role, manager's employee code) and run
`npm run users:import` in `server/`. Usernames are **name.surname@oneinsure.com** (first + last name; the employee code
also works as a sign-in name). New accounts get the default password **Pass@123** and must change it at first sign-in.
Re-running is safe: existing people are updated, passwords are never reset.

`npm run data:wipe-tasks -- --yes` deletes every project and task (users are kept) after writing a JSON backup to `backups/`.
Note: `npm run db:seed` adds the three sample projects again when there are no projects, so don't run it on real data.

## 2. Running the tests

```bash
cd server
npm test            # starts a disposable PostgreSQL on :54330, applies migrations, runs everything, cleans up
npm run typecheck   # server        |   cd ../web && npm run typecheck
```

What is covered (maps to the acceptance scenarios):

| File | Covers |
|---|---|
| `recurrence.test.ts` | daily / weekly / monthly / yearly maths, short months, leap years, relative patterns, limits |
| `workflow.test.ts` | full lifecycle (assign → start → submit → return → approve → dispose), overdue-without-disposal, direct completion, shared vs independent, evidence, drafts, validation, XSS stripping, concurrency |
| `recurring.test.ts` | independent occurrences, edit this/future/series, pattern changes, **idempotent generation (also concurrent)**, rolling horizon, pause/resume/end/skip/reassign |
| `access.test.ts` | auth/session/CSRF/lockout, task privacy (assigner + assignee only), employee and manager scope isolation, hierarchy rules (no cycles), manager-change & deactivation flows, audit trail |
| `insights.test.ts` | dashboards vs known data, search/filter/sort/pagination, CSV/XLSX export (+ formula-injection guard), reminders & notification de-duplication |
| `worklog.test.ts` | checklists (add / tick / rename / reorder / delete, who may edit, locked when finished), time log (assignee only, limits, no future dates, totals, locked when disposed), rescheduling permissions |
| `quickedit.test.ts` | priority by assignee/assigner at every stage, direct status changes with history/approval/disposal records and notifications, assignee limits, shared tasks, duplicate-as-draft |
| `enhancements.test.ts` | several-days-a-month + quarterly recurrence, 2-days-before reminders on each occurrence, daily/weekly repeating overdue reminders that stop on completion, one reminder per recurring series, specific-time reminders, reminder editing permissions, adding/removing assignees (one-time + recurring), change notifications, Excel exports and their visibility |
| `projects.test.ts` | project create/edit/archive/delete permissions, visibility, task privacy inside projects, sub-tasks, blocked-by / is-blocking (self, duplicate, circular), filters, throughput / delay / load numbers |

---------------------------------------------------------------------------------------------------

## 3. Configuration

All configuration is via environment variables – see `server/.env.example` (no real secrets are committed).

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | ≥ 32 random chars (keys the session-token hash). **Change it.** |
| `COOKIE_SECURE` | `true` when served over HTTPS (Secure cookie, HSTS) |
| `WEB_ORIGIN` | Allowed browser origin(s) for CORS (comma-separated) |
| `ORG_TIMEZONE` | Default `Asia/Kolkata`; can also be changed in Settings → System |
| `RECURRENCE_HORIZON_DAYS` | How far ahead recurring occurrences are created (default 60) |
| `ENABLE_SCHEDULER` | `false` to disable in-process jobs (run them elsewhere) |
| `UPLOAD_DIR`, `MAX_UPLOAD_MB` | Attachment storage and size limit |
| `TRUST_PROXY` | Set to `1` behind a reverse proxy so rate limiting sees client IPs |

### Activating e-mail notifications (optional)

In-app notifications work with no external service. To also e-mail every notification, set `SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` and `APP_URL`. A once-a-minute job e-mails notifications that have not yet been
e-mailed and stamps `emailedAt`, so nothing is ever sent twice. Push notifications are not implemented (see limitations).

---------------------------------------------------------------------------------------------------

## 4. Deployment

The API can serve the built web app, so one Node process + PostgreSQL is a complete deployment.

```bash
# build
cd web    && npm ci && npm run build            # -> web/dist
cd ../server && npm ci && npm run build        # -> server/dist (also runs prisma generate)

# database (first time and after every upgrade)
DATABASE_URL=postgresql://user:pass@host:5432/taskflow npx prisma migrate deploy

# first Super Administrator (then sign in and change the password!)
npm run db:seed -- --bare        # creates admin@taskflow.local / Passw0rd!  (override with SEED_PASSWORD=...)

# run (use a process manager: systemd, pm2, a Windows service, a container ...)
NODE_ENV=production node dist/index.js
```

Checklist for production:

1. Put it behind HTTPS (IIS/nginx/Caddy reverse proxy), set `COOKIE_SECURE=true`, `TRUST_PROXY=1`, `WEB_ORIGIN=https://your-host`.
2. Generate a strong `SESSION_SECRET`; use a dedicated PostgreSQL role with only the app database.
3. Back up PostgreSQL **and** the `UPLOAD_DIR` directory together.
4. Run **one** instance with `ENABLE_SCHEDULER=true` (or several – all jobs are idempotent and advisory-locked, so overlap is safe).
5. Change the seeded admin password immediately; never run the full sample seed in production.

Docker is not required; if you prefer containers, run `node dist/index.js` in a `node:22` image and point it at a managed PostgreSQL.

---------------------------------------------------------------------------------------------------

## 5. What is implemented

* Roles: Super Administrator, Administrator (top-level), Manager, Employee + per-user grants (*may assign tasks*, *may assign across departments*).
* Org hierarchy: departments, teams, reporting manager per user, tree view, circular-reporting prevention, controlled manager-change (impact preview + confirmation), controlled deactivation (reports re-homed, open work reassigned/cancelled/kept), soft-deactivation only.
* Tasks: all requested fields, drafts, multi-assignee (independent *default* or shared), rich-text description, attachments, tags, categories, reminders, mandatory/optional evidence, optional approval (per task + org default), direct completion with optional auto-disposal.
* Lifecycle with server-side checks on every transition: Assigned → In Progress → Pending Review → Approved → **Disposed**, plus Returned/Rejected, Reopened, Cancelled, Skipped; **Overdue is calculated**, never a status and never auto-disposes.
* Recurring: daily / weekly (multi-weekday) / monthly (day, last day, or “2nd Tuesday”) / yearly; every N; start & end date, max occurrences, per-occurrence time window; live preview; **real instances** with own id, status, remarks, evidence, timestamps and history; edit this / this-and-future / series; pause, resume, end, skip with reason, reassign future; idempotent rolling-horizon generator with a DB unique constraint.
* **Projects & Tasks** page (right after My Day): project cards with progress, owner, members, dates and status; views *By project* (grouped tables with “Complete x/y”, expandable sub-tasks), *Board* (drag cards to start / complete / approve / return / reopen; only allowed moves are accepted), *All* (sortable table with checklist progress and time-vs-estimate), *Calendar* (month view; drag a task you assigned to another day to reschedule it), *Timeline* (Gantt bars from start to due, 6-week or 4-month zoom, today line), *Priority matrix* (Eisenhower: urgent x important), *Weekly Team Throughput*, *Average Delay by Team* and *Load per person*. Sub-tasks, blocked-by / is-blocking dependencies with cycle prevention, tags, inline priority edits, filters by person / priority / tag. `npm run db:seed` adds three sample projects to an existing database if none exist.
* Per-task **checklists** (assignee + assigner; progress bar) and **time tracking** (assignee logs time; compared with the estimate) in the task details panel.
* **Quick edits** (Notion-style): the assignee *and* the assigner can change priority at any stage until archived; the assigner / Super Admin can move work to **any status** (To do, In progress, Under review, Completed, Archived, Cancelled - every move recorded in history, the assignee notified); assignees start / un-start / complete their own work. Click the due date to reschedule, double-click a title to rename, *Duplicate* copies a task as a draft, project tables have an inline "new task" line, and the All view has **Group by** (status, assignee, priority, project, due date). `POST /instances/:id/priority`, `POST /instances/:id/status {to}`, `POST /tasks/:id/duplicate`.
* **Glass themes**: Ocean (default), Graphite gold, Champagne, Rosé gold, Sapphire gold, Pearl, Arctic, Mocha and Monochrome, each with dark and light modes (avatar menu → Colour theme, or Settings → Account → Appearance).
* **Interactive task cells** everywhere tasks are listed: click the status, priority, assignee or bell to change it in place (only moves the workflow allows you are enabled; the server re-checks every change). Priorities: Low / Medium / High / **Urgent**.
* **Multiple assignees on live tasks**: add or remove people after assignment; everyone affected is notified. Assignees are also notified whenever a task's details, deadline, priority or schedule changes.
* **Reminders** per task, editable at any time by the assigner: any advance period (e.g. 2 days before), at due time, after due, **repeat daily or weekly at a chosen time while overdue (default: daily 09:00) until the work is completed or closed**, and reminders at specific dates/times. A long-overdue recurring task sends one reminder per person per day, not one per missed occurrence. Recurring tasks apply the reminders to every occurrence.
* **Recurrence**: daily, weekly, monthly (one day, **several days e.g. the 1st and 7th**, or “2nd Tuesday”), **quarterly** (= every 3 months) and yearly - wherever a schedule is edited.
* **Project overview** (progress, status counts, overdue / due-soon, owner, members, per-person progress), **People** view (who is doing what), and **Excel exports**: project-wise, task-wise, user-wise, pending, completed, overdue - or everything in one workbook.
* **Download any Projects view**: every view (By project, Board, All, People, Calendar, Timeline, Priority matrix, Weekly throughput, Average delay, Load per person) has a Download button that exports exactly what is on screen - same filters, month, date range, urgency window or number of weeks (`GET /api/projects/view-export.xlsx?view=…`). The Dashboard has People / Projects / Tasks tabs with their own downloads.
* Dashboards (employee, manager, administrator) with date/department filters; reports with CSV and Excel export.
* In-app notifications (assignment, reassignment, due-soon, due-now, overdue, submission, approval/rejection/return, disposal, occurrence due, comments/blockers) with database-level de-duplication; optional e-mail.
* Audit trail for every important action (who / what / when / details), per-instance status history, reassignment records.
* UI: To-Do-style sidebar (My Day, Important, Planned, Assigned to Me/by Me, In Progress, Pending My Review, Completed, Disposed/Archive, Recurring, Team, Reports, Settings), details panel, inline completion, search/filter/sort/pagination, light & dark themes, responsive (desktop → phone), keyboard accessible.

## 6. Known limitations / decisions worth knowing

* **Push notifications** are not implemented (architecture is ready: notifications are rows with a delivery stamp). E-mail needs SMTP settings.
* **Priority and status labels/colours are fixed** in code; Settings configures workflow behaviour (approval default, auto-disposal, multi-assign, assignment mode, timezone, recurrence horizon), not custom status sets.
* **Shared tasks:** when one assignee completes, the others’ copies become *Cancelled* (“completed by …”). If the reviewer later returns the work, only the submitter reworks it.
* **Editing:** “this occurrence” can change title/description/priority/times/review flags. Tags, category, instructions etc. live on the series template and are edited with *this and future* / *entire series*. “Entire series” never touches occurrences that are already submitted/approved/disposed.
* **Pattern changes** re-plan only untouched occurrences from the cut-over date (today for *series*, the selected occurrence for *future*); started or finished occurrences are always kept.
* **Pause** deletes upcoming occurrences nobody has touched (they have no history); resume does not back-fill the paused period.
* **Time zone changes** apply to newly created occurrences; existing ones keep the instant they were scheduled for.
* File uploads are stored on local disk (extension allow-list, random names, forced download). There is no virus scanning – add one if your policy requires it.
* The in-process scheduler is fine for a single server; for very large installations run the jobs from a dedicated worker (`ENABLE_SCHEDULER=false` on the web nodes).
* No self-service password reset (no e-mail dependency assumed): administrators reset passwords in Settings → Users.

## Chat and calls

One-to-one and group chat with files, reactions, mentions, scheduled messages, search, presence and quiet hours, plus audio and video
calls. Server code: `server/src/services/chat`, `server/src/routes/chat.ts`; screens: `web/src/chat`. Chat is off until it is set up:

1. Run `server/sql/TaskFlow_MSSQL_04_Chat.sql`, then `server/sql/OneTask_MSSQL_05_ChatAccess.sql` on the database (add 14 tables, change nothing
   else, safe to run again).
2. In `server/.env`: `CHAT_ENABLED=true` and `CHAT_FILES_DIR` (a folder outside the website). Files are checked and scanned by
   Windows Defender before anyone can open them.
3. For calls: `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` of a LiveKit server. Without them chat works
   and the call buttons are hidden. `LIVEKIT_PUBLIC_URL` may be a path on the same site.
4. `npm ci` in `server`, build both parts, restart the API.
5. Give people access: Settings > People > the row's menu > Give chat access (Super Administrators only). Without it a person has no Chat menu.

IIS needs the WebSocket Protocol feature for live updates (`/onetask/api/chat/ws`). Chat tests only run against a database made for
testing: `CHAT_TESTS=isolated CHAT_ENABLED=true npx vitest run tests/chat.test.ts`.
