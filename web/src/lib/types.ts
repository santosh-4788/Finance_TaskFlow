export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type Status = 'ASSIGNED' | 'IN_PROGRESS' | 'PENDING_REVIEW' | 'COMPLETED' | 'APPROVED' | 'RETURNED' | 'REOPENED' | 'DISPOSED' | 'CANCELLED' | 'SKIPPED';
export type Phase = 'UPCOMING' | 'ACTIVE' | 'OVERDUE' | Exclude<Status, 'ASSIGNED' | 'IN_PROGRESS' | 'RETURNED' | 'REOPENED'>;

export interface Me {
  id: number;
  name: string;
  email: string;
  role: Role;
  canAssign: boolean;
  canAssignCrossDept: boolean;
  mustChangePassword: boolean;
  departmentId: number | null;
  teamId: number | null;
  managerId: number | null;
  /** Project hierarchy: TM = Team Manager (owner), TL = Team Leader (co-owner), TME = Team Member. */
  hierarchyRole?: 'TM' | 'TL' | 'TME';
  projects?: { owns: number; leads: number; member: number };
  department?: { name: string } | null;
  timezone: string;
}

export interface UserLite { id: number; name: string; email?: string }

export interface Instance {
  id: number;
  code: string;
  taskId: number;
  taskCode: string;
  seriesId: number | null;
  title: string;
  description: string;
  priority: Priority;
  status: Status;
  phase: Phase;
  overdue: boolean;
  startAt: string;
  dueAt: string;
  scheduledDate: string;
  requiresApproval: boolean;
  evidenceRequired: boolean;
  startedAt: string | null;
  completedAt: string | null;
  completionRemarks: string | null;
  approvedAt: string | null;
  disposedAt: string | null;
  skipReason: string | null;
  assignee: UserLite;
  task: {
    id: number; code: string; type: 'ONE_TIME' | 'RECURRING'; assignmentMode: 'INDEPENDENT' | 'SHARED'; createdBy: UserLite; department: { id: number; name: string } | null;
    category: { id: number; name: string } | null; tags: string[]; instructions: string; expectedOutcome: string; remarks: string; estimatedMinutes: number | null; projectId?: number | null;
  };
  series: { id: number; frequency: string; interval: number; status: string; startTime: string; endTime: string } | null;
  actions: string[];
}

export interface InstanceDetail extends Instance {
  history: { id: number; from: Status | null; to: Status; remarks: string | null; actor: UserLite | null; at: string }[];
  comments: { id: number; kind: 'COMMENT' | 'CLARIFICATION' | 'BLOCKER'; body: string; author: UserLite; at: string }[];
  attachments: { id: number; kind: 'TASK' | 'EVIDENCE'; originalName: string; size: number; createdAt: string }[];
  approvals: { id: number; decision: 'APPROVED' | 'REJECTED' | 'RETURNED'; remarks: string | null; reviewer: UserLite; at: string }[];
  disposal: { by: UserLite; remarks: string | null; at: string } | null;
  reassignments: { id: number; from: UserLite; to: UserLite; by: UserLite; reason: string | null; at: string }[];
  sharedWith: { id: number; status: Status; assignee: UserLite }[];
  checklist: ChecklistItem[];
  timeEntries: TimeEntry[];
  timeSpentMinutes: number;
}
export interface ChecklistItem { id: number; text: string; done: boolean; doneAt: string | null; position: number }
export interface TimeEntry { id: number; minutes: number; note: string; loggedOn: string; user: UserLite; createdAt: string }
export interface Worklog { checklist: ChecklistItem[]; timeEntries: TimeEntry[]; timeSpentMinutes: number }

export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number; pages: number }

export interface Notification { id: number; type: string; title: string; body: string; instanceId: number | null; readAt: string | null; createdAt: string }

export interface OrgUser {
  id: number; name: string; email: string; role: Role; isActive: boolean; departmentId: number | null; teamId: number | null; managerId: number | null;
  canAssign: boolean; canAssignCrossDept: boolean; mustChangePassword: boolean; lastLoginAt: string | null; employeeCode?: string | null; designation?: string | null;
  department: { id: number; name: string } | null; team: { id: number; name: string } | null; manager: UserLite | null;
}
export interface Department { id: number; name: string; isActive: boolean; teams: { id: number; name: string; isActive: boolean }[]; _count?: { users: number } }
export interface Category { id: number; name: string; isActive: boolean }

export interface Recurrence {
  /** QUARTERLY / HALF_YEARLY are UI presets: sent to the server as MONTHLY with interval x 3 / x 6. */
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';
  interval: number;
  byWeekday: number[];
  /** day = one day of the month, days = several (e.g. 1st and 7th), relative = "2nd Tuesday". */
  monthMode: 'day' | 'days' | 'relative';
  monthDay: number;
  monthDays: number[];
  monthNth: number;
  monthWeekday: number;
  yearMonth: number;
  yearDay: number;
  startDate: string;
  endDate: string;
  maxOccurrences: string;
  startTime: string;
  endTime: string;
}

export interface Settings {
  timezone: string;
  defaultRequiresApproval: boolean;
  autoDisposeDirect: boolean;
  allowMultiAssign: boolean;
  defaultAssignmentMode: 'INDEPENDENT' | 'SHARED';
  recurrenceHorizonDays: number;
  defaultReminders: Reminders;
}

export interface Series {
  id: number; taskId: number; taskCode: string; title: string; priority: Priority; createdBy: UserLite; department: string | null; assignees: UserLite[];
  frequency: string; description: string; startDate: string; endDate: string | null; maxOccurrences: number | null; startTime: string; endTime: string;
  status: 'ACTIVE' | 'PAUSED' | 'ENDED'; stats: { total: number; done: number; overdue: number; compliance: number | null; nextDate: string | null }; canManage?: boolean;
}

// ---- Projects & Tasks ---------------------------------------------------------------------------------------
export type ProjectStatus = 'PLANNING' | 'ACTIVE' | 'ON_HOLD' | 'COMPLETED';
export type StatusGroup = 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE' | 'CLOSED';
export interface ProjectLite { id: number; name: string; icon: string; color: string }
export interface Project extends ProjectLite {
  description: string; status: ProjectStatus; startDate: string | null; endDate: string | null; archived: boolean; createdAt: string;
  owner: UserLite; members: (UserLite & { role: 'LEAD' | 'MEMBER' })[]; stats: { total: number; done: number; inProgress: number; overdue: number }; canManage: boolean; canContribute: boolean;
  /** My place in this project's hierarchy: OWNER = Team Manager, LEAD = Team Leader, MEMBER = Team Member. */
  myRole: 'OWNER' | 'LEAD' | 'MEMBER' | null; canDelete: boolean;
}
export interface TaskRef { taskId: number; code: string; title: string; done: boolean; restricted: boolean }
export interface ProjectTask extends Instance {
  group: StatusGroup; project: ProjectLite | null; parentTaskId: number | null; subtaskCount: number; blockedBy: TaskRef[]; blocking: TaskRef[]; blocked: boolean;
  checklist: { done: number; total: number }; timeSpentMinutes: number;
}
export interface Reminders {
  beforeDueMinutes: number[]; atDue: boolean; afterOverdueMinutes: number[];
  overdueRepeat?: 'none' | 'daily' | 'weekly'; overdueRepeatTime?: string; customAt?: string[];
}
export interface TaskAssigneeState { user: UserLite; instanceId: number | null; status: Status | null; group: StatusGroup | null; overdue: boolean }
export interface TaskRelations {
  taskId: number; project: ProjectLite | null; parent: { id: number; title: string } | null; subtasks: { id: number; title: string; code: string; done: boolean }[];
  blockedBy: TaskRef[]; blocking: TaskRef[]; blocked: boolean; canEdit: boolean;
  canEditReminders: boolean; type: 'ONE_TIME' | 'RECURRING'; state: 'DRAFT' | 'ACTIVE' | 'CANCELLED'; assignmentMode: 'INDEPENDENT' | 'SHARED';
  assignees: TaskAssigneeState[]; reminders: Partial<Reminders>;
  recurrence: { description: string; startTime: string; endTime: string; status: string; seriesId: number; endDate: string | null } | null;
}
export interface ProjectInsights {
  weeks: string[];
  throughput: { team: string; counts: number[]; total: number }[];
  delay: { team: string; avgDelayDays: number; late: number; total: number }[];
  load: { user: UserLite; team: string; open: number; inProgress: number; review: number; overdue: number; high: number }[];
}
