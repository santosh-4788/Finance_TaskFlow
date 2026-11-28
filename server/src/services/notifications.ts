import type { NotificationType } from '../lib/enums';
import type { Db } from '../lib/db';

export interface NewNotification {
  userId: number;
  type: NotificationType;
  title: string;
  body?: string;
  instanceId?: number | null;
  /** Identifies the *event*. The same (user, dedupeKey) is only ever delivered once. */
  dedupeKey: string;
}

/** Idempotent: duplicates (same user + dedupeKey) are silently skipped by the unique index. Returns rows actually created. */
export async function notify(db: Db, items: NewNotification[]): Promise<number> {
  if (!items.length) return 0;
  // Drop events already delivered (and repeats inside this batch) - SQL Server has no "skip duplicates".
  const key = (n: { userId: number; dedupeKey: string }) => `${n.userId}|${n.dedupeKey}`;
  const seen = new Set(
    (await db.notification.findMany({ where: { OR: items.map((n) => ({ userId: n.userId, dedupeKey: n.dedupeKey })) }, select: { userId: true, dedupeKey: true } })).map(key),
  );
  const rows = items
    .filter((n) => (seen.has(key(n)) ? false : (seen.add(key(n)), true)))
    .map((n) => ({ userId: n.userId, type: n.type, title: n.title, body: n.body ?? '', instanceId: n.instanceId ?? null, dedupeKey: n.dedupeKey }));
  if (!rows.length) return 0;
  try {
    return (await db.notification.createMany({ data: rows })).count;
  } catch (e) {
    if ((e as { code?: string }).code !== 'P2002') throw e;
    // Another job delivered some of them at the same moment: insert one by one and skip the duplicates.
    let n = 0;
    for (const data of rows) {
      try { await db.notification.create({ data }); n++; } catch (err) { if ((err as { code?: string }).code !== 'P2002') throw err; }
    }
    return n;
  }
}
