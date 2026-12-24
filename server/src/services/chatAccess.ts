/** Who may use chat (table MST_ChatAccess): off for everyone until a Super Administrator gives it in Settings > People. */
import { config } from '../lib/config';
import { Prisma, prisma, type Db } from '../lib/db';

/** Ids of everyone with chat. Empty while chat is switched off, so the table is not needed then. */
export async function chatUserIds(db: Db = prisma): Promise<Set<number>> {
  if (!config.chatEnabled) return new Set();
  return new Set((await db.$queryRaw<{ userId: number }[]>(Prisma.sql`SELECT userId FROM MST_ChatAccess`)).map((r) => r.userId));
}

export async function setChatAccess(db: Db, userId: number, allowed: boolean, byId: number) {
  if (!config.chatEnabled) return;
  if (allowed) await db.$executeRaw(Prisma.sql`INSERT MST_ChatAccess (userId, grantedById) SELECT ${userId}, ${byId} WHERE NOT EXISTS (SELECT 1 FROM MST_ChatAccess WITH (UPDLOCK, HOLDLOCK) WHERE userId = ${userId})`);
  else await db.$executeRaw(Prisma.sql`DELETE MST_ChatAccess WHERE userId = ${userId}`);
}
