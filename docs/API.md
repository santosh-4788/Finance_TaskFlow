# TaskFlow REST API

Base path `/api`. JSON in / JSON out. Authentication is a session cookie (`tf_session`, httpOnly, SameSite=Lax).

**Every state-changing request (POST/PUT/PATCH/DELETE) must send the header `X-Requested-With: taskflow`** (CSRF defence).
Errors share one shape: `{ "error": { "code": "FORBIDDEN", "message": "…", "details": … } }`.
Common codes: `BAD_REQUEST 400`, `UNAUTHORIZED 401`, `FORBIDDEN 403`, `NOT_FOUND 404` (also returned for records you may not see),
`CONFLICT 409`, `LOCKED 423`, `CONFIRM_REQUIRED 409`, `PASSWORD_CHANGE_REQUIRED 403`.

Task IDs are shown as `TSK-000123` (the definition) and `TI-000456` (a work item = one occurrence × one assignee). In the API
they are integers; `q=TI-000456`, `q=TSK-12` or `q=456` are accepted in search.

## Auth
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | `{email,password}` → `{user}`; sets cookie. 5 failures lock the account 15 min; IP rate-limited |
| POST | `/auth/logout` | |
| GET | `/auth/me` | current user (`mustChangePassword`, `timezone`) |
| POST | `/auth/change-password` | `{currentPassword,newPassword}` – signs out other sessions |

## Tasks (definitions)
| Method | Path | Notes |
|---|---|---|
| POST | `/tasks` | Create. `saveAs: "draft"\|"assign"`. One-time: `startDate,startTime,dueDate,dueTime` (org tz). Recurring: `recurrence:{frequency,interval,byWeekday,monthDay\|monthDays[]\|monthNth+monthWeekday,yearMonth,yearDay,startDate,endDate,maxOccurrences,startTime,endTime}`. Also `assigneeIds, priority, description, instructions, expectedOutcome, remarks, departmentId, teamId, categoryId, tags, estimatedMinutes, evidenceRequired, requiresApproval, assignmentMode, reminders, projectId, parentId` (a sub-task inherits its parent's project) |
| POST | `/tasks/recurrence/preview` | `{…recurrence}` → `{valid,errors,dates[12],description}` |
| GET | `/tasks/drafts` | my drafts |
| GET | `/tasks/:id` | definition (drafts only visible to the creator) |
| PUT | `/tasks/:id` | update a **draft** (`saveAs: "assign"` assigns it) |
| POST | `/tasks/:id/assign` | assign a saved draft |
| DELETE | `/tasks/:id` | delete a draft |
| POST | `/tasks/:id/attachments` | multipart `file` (creator only) |
| GET | `/tasks/:id/relations` | project, parent, sub-tasks, `blockedBy[]`, `blocking[]`, `blocked`, `canEdit`, `assignees[] {user, status, group, overdue}`, `reminders`, `recurrence {description,...}` |
| POST | `/tasks/:id/assignees` | `{userIds}` (assigner only, active tasks). One-time: each person gets their own copy with the current schedule; recurring: occurrences from today. New people are notified |
| DELETE | `/tasks/:id/assignees/:userId?reason=` | cancels that person's unfinished work and notifies them; the last assignee can't be removed |
| PUT | `/tasks/:id/reminders` | `{beforeDueMinutes[], atDue, afterOverdueMinutes[], overdueRepeat: none\|daily\|weekly, overdueRepeatTime: HH:mm, customAt[] (ISO)}` (assigner only) |
| PUT | `/tasks/:id/project` | `{projectId\|null, parentId?}` (creator only). Sub-tasks move with their parent; one level deep |
| POST | `/tasks/:id/dependencies` | `{blockedById}` (creator only). `409` on duplicates or circular links |
| DELETE | `/tasks/:id/dependencies/:blockedById` | remove a dependency |

## Work items (instances)
| Method | Path | Notes |
|---|---|---|
| GET | `/instances` | **List.** `view` = `my-day, important, planned, assigned-to-me, assigned-by-me, in-progress, pending-review, completed, disposed, team, all`; `scope=all` for completed/disposed; filters `q,status(csv),priority(csv),departmentId,createdById,assigneeId,seriesId,taskId,from,to,overdue`; `sort=dueAt\|priority\|createdAt\|status\|title`, `order`, `page`, `pageSize≤100`. Always restricted to what you may see |
| GET | `/instances/counts` | sidebar badges |
| GET | `/instances/:id` | detail: history, comments, attachments, approvals, disposal, reassignments, `actions[]` available to **you** |
| POST | `/instances/:id/actions/:action` | `start`, `complete {remarks}`, `approve {remarks?}`, `return {remarks, decision:"RETURNED"\|"REJECTED"}`, `dispose {remarks?}`, `reopen {remarks}`, `cancel {remarks}`, `skip {remarks}` (occurrences), `reassign {toUserId, remarks?}` |
| PATCH | `/instances/:id` | edit with `scope: THIS\|FUTURE\|SERIES` (see README for semantics); `pattern` changes the repeat rule |
| POST | `/instances/:id/comments` | `{body, kind: COMMENT\|CLARIFICATION\|BLOCKER}` |
| POST | `/instances/:id/evidence` | multipart `file` (assignee, while open) |
| POST | `/instances/:id/checklist` | `{text}` (assignee or assigner, until the work is finished). Returns `{checklist, timeEntries, timeSpentMinutes}` |
| PATCH / DELETE | `/instances/:id/checklist/:itemId` | `{text?, done?, position?}` (position = move to index) |
| POST | `/instances/:id/time` | `{minutes 1-1440, note?, date?}` - **assignee only**, never a future date, not once disposed |
| DELETE | `/instances/:id/time/:entryId` | own entries (Super Admin: any) |
| GET | `/attachments/:id/download` | forced download, authorised per task |

## Projects & Tasks
A project only groups tasks: inside a project everyone still sees only the work they assigned or were assigned (Super Admin: all). Dependency tasks you cannot see are returned as `"Restricted task"`.

| Method | Path | Notes |
|---|---|---|
| GET | `/projects` | projects you own, are a member of, or have tasks in. `includeArchived=true`, `contributable=true` (ones you may add tasks to). Each has `stats {total,done,inProgress,overdue}`, `canManage`, `canContribute` |
| POST | `/projects` | anyone who may create tasks. `{name, icon, color, description, status: PLANNING\|ACTIVE\|ON_HOLD\|COMPLETED, startDate, endDate, memberIds}` |
| PATCH | `/projects/:id` | owner / Super Admin. Same fields + `archived` |
| DELETE | `/projects/:id` | owner / Super Admin. Tasks are kept (become "no project") |
| GET | `/projects/tasks` | rows for the By project / Board / All views. `projectId, q, assigneeId, priority(csv), tag, group(csv: TODO,IN_PROGRESS,REVIEW,DONE,CLOSED), includeClosed`. Each row = instance + `group, project, parentTaskId, subtaskCount, blockedBy, blocking, blocked, checklist {done,total}, timeSpentMinutes` |
| GET | `/projects/export.xlsx` | `report = all\|projects\|tasks\|people\|pending\|completed\|overdue`, `projectId?`. Formatted workbook of what you can see |
| GET | `/projects/insights` | `projectId?, weeks (2-26)` → `throughput` (finished per ISO week per team), `delay` (avg days late per team), `load` (open work per person) |

## Recurring series
| Method | Path | Notes |
|---|---|---|
| GET | `/series?status=` | visible series with stats |
| GET | `/series/:id` | + `canManage` |
| POST | `/series/:id/pause` · `/resume` · `/end {reason?}` | |
| POST | `/series/:id/reassign` | `{fromUserId,toUserId,reason?}` – future, not-started occurrences |

## Users & organisation
| Method | Path | Notes |
|---|---|---|
| GET | `/users` | yourself + your reporting subtree (Super Admin: everyone). `q, active, departmentId` |
| GET | `/users/assignable` | who you may assign to |
| GET | `/users/hierarchy` | org tree (your subtree) |
| POST/PATCH | `/users`, `/users/:id` | **Super Admin.** PATCH with a new `managerId` returns `409 CONFIRM_REQUIRED {impact}` until `confirmManagerChange:true` |
| GET | `/users/:id/impact` | open-task impact of a manager change |
| POST | `/users/:id/deactivate` | `{openTasks: KEEP\|REASSIGN\|CANCEL, reassignToId, newManagerForReports}` |
| POST | `/users/:id/activate`, `/reset-password` | |
| GET | `/org/departments`, `/org/categories` | everyone |
| POST/PATCH | `/org/departments`, `/org/teams`, `/org/categories` | Super Admin |

## Insight & admin
| Method | Path | Notes |
|---|---|---|
| GET | `/dashboard/employee` · `/dashboard/manager` · `/dashboard/admin` | manager/admin accept `from,to,departmentId` |
| GET | `/reports/tasks` · `/reports/export.csv` · `/reports/export.xlsx` | supervisors; same filters as `/instances` |
| GET | `/notifications`, `/notifications/count`; POST `/notifications/:id/read`, `/notifications/read-all` | own only |
| GET/PUT | `/settings` | read: everyone; write: Super Admin |
| GET | `/admin/audit`, `/admin/audit/instance/:id` | Super Admin |
| POST | `/admin/jobs/occurrences`, `/admin/jobs/reminders` | Super Admin – run the jobs now |
