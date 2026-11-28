// Allowed values of the text "enum" columns. SQL Server has no enum type, so these are NVARCHAR(32) columns
// with CHECK constraints; the types below replace the enum types Prisma generated for PostgreSQL.

export const RoleValues = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE'] as const;
export type Role = (typeof RoleValues)[number];
export const PriorityValues = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type Priority = (typeof PriorityValues)[number];
export const TaskTypeValues = ['ONE_TIME', 'RECURRING'] as const;
export type TaskType = (typeof TaskTypeValues)[number];
export const TaskStateValues = ['DRAFT', 'ACTIVE', 'CANCELLED'] as const;
export type TaskState = (typeof TaskStateValues)[number];
export const AssignmentModeValues = ['INDEPENDENT', 'SHARED'] as const;
export type AssignmentMode = (typeof AssignmentModeValues)[number];
export const InstanceStatusValues = ['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'RETURNED', 'REOPENED', 'DISPOSED', 'CANCELLED', 'SKIPPED'] as const;
export type InstanceStatus = (typeof InstanceStatusValues)[number];
export const FrequencyValues = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Frequency = (typeof FrequencyValues)[number];
export const SeriesStatusValues = ['ACTIVE', 'PAUSED', 'ENDED'] as const;
export type SeriesStatus = (typeof SeriesStatusValues)[number];
export const ReviewDecisionValues = ['APPROVED', 'REJECTED', 'RETURNED'] as const;
export type ReviewDecision = (typeof ReviewDecisionValues)[number];
export const CommentKindValues = ['COMMENT', 'CLARIFICATION', 'BLOCKER'] as const;
export type CommentKind = (typeof CommentKindValues)[number];
export const AttachmentKindValues = ['TASK', 'EVIDENCE'] as const;
export type AttachmentKind = (typeof AttachmentKindValues)[number];
export const ProjectStatusValues = ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED'] as const;
export type ProjectStatus = (typeof ProjectStatusValues)[number];
export const NotificationTypeValues = ['ASSIGNED', 'REASSIGNED', 'DUE_SOON', 'DUE_NOW', 'OVERDUE', 'OCCURRENCE_DUE', 'SUBMITTED', 'APPROVED', 'REJECTED', 'RETURNED', 'DISPOSED', 'REOPENED', 'CANCELLED', 'COMMENT', 'BLOCKER', 'UPDATED', 'REMINDER'] as const;
export type NotificationType = (typeof NotificationTypeValues)[number];
export const ProjectRoleValues = ['LEAD', 'MEMBER'] as const;
export type ProjectRole = (typeof ProjectRoleValues)[number];
