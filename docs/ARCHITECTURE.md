# Architecture notes

## Data model (server/prisma/schema.prisma)

```
Department 1─* Team            User ──manager──> User   (reporting hierarchy, no cycles)
Task  (definition) ──1:1── RecurrenceSeries (rule)         Task ──*── TaskAssignee ──> User
Task ──1:*── TaskInstance  (the unit of work: occurrence × assignee)
TaskInstance ─* StatusHistory | Comment | Attachment | ApprovalRecord | Reassignment ─1 DisposalRecord
Notification (unique per user+dedupeKey) · AuditLog (append-only) · Session (hashed token) · Setting
```

* **Series vs occurrences are separate.** A recurring `Task` owns one `RecurrenceSeries`; each occurrence is a real
  `TaskInstance` row with its own status, remarks, evidence, timestamps and audit history. Completing/disposing one row
  cannot affect another.
* **Idempotency is a database guarantee:** `UNIQUE (seriesId, scheduledDate, assigneeId)` + `createMany skipDuplicates`, plus a
  per-series `pg_advisory_xact_lock`. Run the job twice, or from two servers at once – no duplicates.
* **Rolling horizon:** only `recurrenceHorizonDays` ahead are materialised (default 60), in batches, tracked by
  `generatedThrough`. A five-year daily series does not create 1,800 rows up front.
* **Completed ≠ Disposed:** distinct statuses (`COMPLETED/APPROVED` vs `DISPOSED`) and a separate `DisposalRecord`.
* **Overdue is derived** (`open status AND dueAt < now`) – never stored, never changes workflow state.
* **Times:** instants are UTC; an occurrence's calendar date is a `YYYY-MM-DD` string in the organisation time zone and its
  wall-clock window is converted with that zone (09:00–10:00 IST = 03:30–04:30 UTC). Calendar maths is done on plain dates, so DST
  or offsets cannot shift an occurrence to the wrong day.
* **Short-month policy:** monthly “31st” → last day of shorter months (Jan 31, Feb 28/29, Mar 31 …, each month computed
  independently so it does not drift); yearly “29 Feb” → 28 Feb in common years.

## Authorisation (server/src/services/permissions.ts)

One class decides everything; routes never check roles ad hoc.

* **Visibility (private by default):** a task is visible only to the person it is assigned to, the person who assigned it, and
  the Super Administrator. Managers and administrators higher up the reporting line do **not** see it unless they assigned it.
  Out-of-scope records answer **404** (existence is not revealed). Team views and dashboards therefore cover only what *you* assigned.
* **Authority** (review / dispose / reopen / cancel / reassign / edit): the creator or the Super Administrator. Assignees never
  review their own work unless they also created it (self-assigned tasks skip review).
* **Assignment:** The reporting hierarchy only limits who you may assign to: Managers/Admins → their subtree (+self); Employees only if granted *may assign* (same department peers);
  *assign across departments* is a separate explicit grant.
* Every list query is `AND(visibility, view, filters)` – no filter can widen visibility.
* Lifecycle transitions are compare-and-swap on the current status inside a transaction, so two simultaneous actions cannot both
  succeed (tested).

## Security measures

bcrypt (cost 12) · session token hashed (HMAC) in DB, httpOnly + SameSite cookie, 12 h TTL · lockout + IP rate limit ·
unknown-user timing equalised · CSRF custom-header + Origin check · helmet headers · zod validation on every input · rich text
sanitised with an allow-list · Prisma parameterised queries (raw SQL only with bound parameters) · upload allow-list, random
filenames, size cap, forced download + `nosniff` + sandbox CSP · CSV/XLSX formula-injection guard · mass-assignment safe
(creator/state/status are never taken from the client) · password-change forces sign-out of other sessions · deactivation kills
sessions · secrets only via environment.

## Jobs (server/src/jobs/scheduler.ts)

| Job | Schedule | Purpose |
|---|---|---|
| occurrences | boot + hourly | top up each active series to the horizon |
| reminders | every minute | before-due / at-due / overdue / occurrence-due notifications (deterministic `dedupeKey`s) + optional e-mail |
| sessions | daily | purge expired sessions |
