import { PrismaClient, Prisma } from '@prisma/client';
import type * as E from './enums';

/** True when DATABASE_URL points at SQL Server (database TaskFlow, tables MST_* / TRN_*); false for the old PostgreSQL database. */
export const IS_MSSQL = (process.env.DATABASE_URL ?? '').startsWith('sqlserver:');

/**
 * Soft delete: deleted tasks, projects and work items keep their rows with isActive = false.
 * Every read of those three models hides inactive rows unless the query names `isActive` itself
 * (`isActive: false` lists deleted items; `isActive: undefined` returns both). Writes are not filtered.
 */
const SOFT = new Set(['Task', 'Project', 'TaskInstance']);
const READS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

/**
 * SQL Server has no array or JSON column types: these columns are NVARCHAR(MAX) holding JSON text.
 * Writes are serialised here and reads parsed back (see `result` below), so the rest of the code keeps
 * working with real arrays / objects.
 */
const JSON_KEYS = new Set(['tags', 'reminders', 'byWeekday', 'monthDays', 'details', 'value']);
function toJsonText(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(toJsonText);
  if (!data || typeof data !== 'object' || data instanceof Date) return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (JSON_KEYS.has(k) && v !== undefined && v !== null && typeof v !== 'string') {
      const inner = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && 'set' in v ? (v as { set: unknown }).set : v;
      out[k] = typeof inner === 'string' ? inner : JSON.stringify(inner);
    } else out[k] = toJsonText(v);
  }
  return out;
}
const parse = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== 'string') return (v ?? fallback) as T;
  try { return JSON.parse(v) as T; } catch { return fallback; }
};

// The SQL Server is remote: allow more time for interactive transactions than the 5 s default.
export const prisma = new PrismaClient({ transactionOptions: { maxWait: 15000, timeout: 30000 } })
  // Text "enum" columns come back typed with their allowed values (see lib/enums.ts).
  .$extends({
    name: 'enum-types',
    result: {
      user: { role: { needs: { role: true }, compute: (r) => r.role as E.Role } },
      task: { priority: { needs: { priority: true }, compute: (r) => r.priority as E.Priority }, type: { needs: { type: true }, compute: (r) => r.type as E.TaskType }, state: { needs: { state: true }, compute: (r) => r.state as E.TaskState }, assignmentMode: { needs: { assignmentMode: true }, compute: (r) => r.assignmentMode as E.AssignmentMode } },
      project: { status: { needs: { status: true }, compute: (r) => r.status as E.ProjectStatus } },
      projectMember: { role: { needs: { role: true }, compute: (r) => r.role as E.ProjectRole } },
      recurrenceSeries: { frequency: { needs: { frequency: true }, compute: (r) => r.frequency as E.Frequency }, status: { needs: { status: true }, compute: (r) => r.status as E.SeriesStatus } },
      taskInstance: { priority: { needs: { priority: true }, compute: (r) => r.priority as E.Priority }, status: { needs: { status: true }, compute: (r) => r.status as E.InstanceStatus } },
      statusHistory: { fromStatus: { needs: { fromStatus: true }, compute: (r) => r.fromStatus as E.InstanceStatus | null }, toStatus: { needs: { toStatus: true }, compute: (r) => r.toStatus as E.InstanceStatus } },
      comment: { kind: { needs: { kind: true }, compute: (r) => r.kind as E.CommentKind } },
      attachment: { kind: { needs: { kind: true }, compute: (r) => r.kind as E.AttachmentKind } },
      approvalRecord: { decision: { needs: { decision: true }, compute: (r) => r.decision as E.ReviewDecision } },
      notification: { type: { needs: { type: true }, compute: (r) => r.type as E.NotificationType } },
    },
  })
  .$extends({
    name: 'json-text',
    result: {
      task: {
        tags: { needs: { tags: true }, compute: (t) => parse<string[]>(t.tags, []) },
        reminders: { needs: { reminders: true }, compute: (t) => parse<Prisma.JsonValue>(t.reminders, {}) },
      },
      recurrenceSeries: {
        byWeekday: { needs: { byWeekday: true }, compute: (s) => parse<number[]>(s.byWeekday, []) },
        monthDays: { needs: { monthDays: true }, compute: (s) => parse<number[]>(s.monthDays, []) },
      },
      auditLog: { details: { needs: { details: true }, compute: (a) => parse<Prisma.JsonValue>(a.details, {}) } },
      setting: { value: { needs: { value: true }, compute: (s) => parse<Prisma.JsonValue>(s.value, null) } },
    },
  })
  .$extends({
    name: 'soft-delete+json-writes',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (SOFT.has(model) && READS.has(operation)) {
            const a = (args ?? {}) as { where?: Record<string, unknown> };
            if (!a.where || !('isActive' in a.where)) a.where = { ...(a.where ?? {}), isActive: true };
            return query(a as typeof args);
          }
          if (IS_MSSQL && WRITES.has(operation)) {
            const a = { ...(args as Record<string, unknown>) };
            for (const k of ['data', 'create', 'update']) if (k in a) a[k] = toJsonText(a[k]);
            return query(a as typeof args);
          }
          return query(args);
        },
      },
    },
  });

export type Tx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;
/** Either the root client or a transaction client - service functions accept both. */
export type Db = typeof prisma | Tx;
export { Prisma };

/** Case-insensitive `contains` etc. PostgreSQL needs `mode: 'insensitive'`; SQL Server is case-insensitive by collation and rejects it. */
export const ci = (IS_MSSQL ? {} : { mode: 'insensitive' }) as {};

/** Value for an array / JSON column: JSON text on SQL Server, the value itself on PostgreSQL (typed for the SQL Server client). */
export const J = (v: unknown) => (IS_MSSQL ? JSON.stringify(v ?? null) : v) as string;

/** Filter "task has this tag": a real array on PostgreSQL, JSON text on SQL Server. */
export const hasTag = (tag: string) => (IS_MSSQL ? { contains: JSON.stringify(tag) } : { has: tag }) as never;

/** Columns that point at a work item (TaskInstance). SQL Server has no ON DELETE CASCADE here, so children go first. */
export async function deleteInstances(tx: Tx, where: Prisma.TaskInstanceWhereInput) {
  const ids = (await tx.taskInstance.findMany({ where: { ...where, isActive: undefined }, select: { id: true } })).map((i) => i.id);
  if (!ids.length) return { count: 0 };
  const w = { instanceId: { in: ids } };
  await tx.statusHistory.deleteMany({ where: w });
  await tx.comment.deleteMany({ where: w });
  await tx.attachment.deleteMany({ where: w });
  await tx.approvalRecord.deleteMany({ where: w });
  await tx.disposalRecord.deleteMany({ where: w });
  await tx.reassignment.deleteMany({ where: w });
  await tx.notification.deleteMany({ where: w });
  await tx.checklistItem.deleteMany({ where: w });
  await tx.timeEntry.deleteMany({ where: w });
  return tx.taskInstance.deleteMany({ where: { id: { in: ids } } });
}
