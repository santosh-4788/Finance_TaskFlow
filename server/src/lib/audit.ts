import type { Db } from './db';

/** Append-only audit trail. Pass the transaction client so the audit row commits or rolls back with the change. */
export async function audit(
  db: Db,
  actorId: number | null,
  action: string,
  entityType: string,
  entityId: number | string,
  details: Record<string, unknown> = {},
  ip?: string | null,
) {
  await db.auditLog.create({
    data: { actorId, action, entityType, entityId: String(entityId), details: details as any, ip: ip ?? null },
  });
}
