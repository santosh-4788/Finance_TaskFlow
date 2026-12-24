/**
 * The test suite runs against the real OneTask SQL Server database (DATABASE_URL in server/.env).
 * Every test creates its own throw-away people (emails ending in @test.local), departments, tasks and projects.
 *
 * setup():    records the highest id in every table and a snapshot of MST_Setting.
 * teardown(): deletes every row the tests created - only rows that belong to the test people or were created after
 *             the snapshot by them - and restores MST_Setting. Real data is never touched; the before/after counts
 *             of real rows are compared and printed.
 */
import fs from 'fs';
import path from 'path';

type Snapshot = { maxUser: number; maxDept: number; maxTeam: number; maxCategory: number; settings: { key: string; value: string }[]; realCounts: Record<string, number> };
const FILE = path.resolve(__dirname, '..', '.test-snapshot.json');

async function db() {
  process.loadEnvFile?.(path.resolve(__dirname, '..', '.env'));
  const { PrismaClient } = await import('@prisma/client');
  return new PrismaClient();
}

const TABLES = ['MST_Department', 'MST_Team', 'MST_Category', 'MST_User', 'MST_Project', 'MST_ProjectMember', 'MST_Setting', 'TRN_Session', 'TRN_Task', 'TRN_TaskDependency', 'TRN_TaskAssignee', 'TRN_RecurrenceSeries', 'TRN_TaskInstance', 'TRN_StatusHistory', 'TRN_Comment', 'TRN_Attachment', 'TRN_ApprovalRecord', 'TRN_DisposalRecord', 'TRN_Reassignment', 'TRN_Notification', 'TRN_AuditLog', 'TRN_ChecklistItem', 'TRN_TimeEntry'];

/** Row counts of real (non-test) data, used to prove the cleanup left it alone. */
async function realCounts(p: Awaited<ReturnType<typeof db>>, maxUser: number) {
  const out: Record<string, number> = {};
  const rows = await p.$queryRawUnsafe<{ t: string; n: number }[]>(
    `SELECT 'users' t, COUNT(*) n FROM dbo.MST_User WHERE id <= ${maxUser}
     UNION ALL SELECT 'tasks', COUNT(*) FROM dbo.TRN_Task WHERE createdById <= ${maxUser}
     UNION ALL SELECT 'items', COUNT(*) FROM dbo.TRN_TaskInstance WHERE assigneeId <= ${maxUser}
     UNION ALL SELECT 'projects', COUNT(*) FROM dbo.MST_Project WHERE ownerId <= ${maxUser}
     UNION ALL SELECT 'departments', COUNT(*) FROM dbo.MST_Department
     UNION ALL SELECT 'categories', COUNT(*) FROM dbo.MST_Category`,
  );
  for (const r of rows) out[r.t] = Number(r.n);
  return out;
}

export async function setup() {
  const p = await db();
  const one = async (sql: string) => Number(((await p.$queryRawUnsafe<{ n: number | null }[]>(sql))[0]?.n) ?? 0);
  const maxUser = await one('SELECT MAX(id) n FROM dbo.MST_User');
  const snap: Snapshot = {
    maxUser,
    maxDept: await one('SELECT MAX(id) n FROM dbo.MST_Department'),
    maxTeam: await one('SELECT MAX(id) n FROM dbo.MST_Team'),
    maxCategory: await one('SELECT MAX(id) n FROM dbo.MST_Category'),
    settings: await p.$queryRawUnsafe('SELECT [key], [value] FROM dbo.MST_Setting'),
    realCounts: await realCounts(p, maxUser),
  };
  fs.writeFileSync(FILE, JSON.stringify(snap));
  console.log('[tests] SQL Server OneTask snapshot', snap.realCounts);
  await p.$disconnect();
}

export async function teardown() {
  if (!fs.existsSync(FILE)) return;
  const snap: Snapshot = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const p = await db();
  const U = `SELECT id FROM dbo.MST_User WHERE id > ${snap.maxUser} AND email LIKE '%@test.local'`;
  const CU = U.replace(/'/g, "''");
  const T = `SELECT id FROM dbo.TRN_Task WHERE createdById IN (${U})`;
  const P = `SELECT id FROM dbo.MST_Project WHERE ownerId IN (${U})`;
  const I = `SELECT id FROM dbo.TRN_TaskInstance WHERE taskId IN (${T}) OR assigneeId IN (${U})`;
  const sql = `
    SET XACT_ABORT ON;
    BEGIN TRAN;
    IF OBJECT_ID(N'dbo.MST_ChatAccess') IS NOT NULL EXEC(N'DELETE FROM dbo.MST_ChatAccess WHERE userId IN (${CU}) OR grantedById IN (${CU})');
    IF OBJECT_ID(N'dbo.TRN_ChatConversation') IS NOT NULL EXEC(N'
      SELECT id INTO #c FROM dbo.TRN_ChatConversation WHERE createdById IN (${CU});
      SELECT id INTO #m FROM dbo.TRN_ChatMessage WHERE conversationId IN (SELECT id FROM #c);
      DELETE FROM dbo.TRN_ChatScheduled WHERE conversationId IN (SELECT id FROM #c);
      ${['Reaction', 'Mention', 'Saved', 'Pinned'].map((t) => `DELETE FROM dbo.TRN_Chat${t} WHERE messageId IN (SELECT id FROM #m);`).join(' ')}
      DELETE FROM dbo.TRN_ChatCallParticipant WHERE callId IN (SELECT id FROM dbo.TRN_ChatCall WHERE conversationId IN (SELECT id FROM #c));
      DELETE FROM dbo.TRN_ChatCall WHERE conversationId IN (SELECT id FROM #c);
      UPDATE dbo.TRN_ChatConversation SET imageFileId = NULL WHERE id IN (SELECT id FROM #c);
      DELETE FROM dbo.TRN_ChatFile WHERE conversationId IN (SELECT id FROM #c);
      UPDATE dbo.TRN_ChatMessage SET replyToId = NULL WHERE id IN (SELECT id FROM #m);
      DELETE FROM dbo.TRN_ChatMessage WHERE id IN (SELECT id FROM #m);
      DELETE FROM dbo.TRN_ChatParticipant WHERE conversationId IN (SELECT id FROM #c);
      DELETE FROM dbo.TRN_ChatConversation WHERE id IN (SELECT id FROM #c);
      DELETE FROM dbo.TRN_ChatFavourite WHERE userId IN (${CU});
      DELETE FROM dbo.MST_ChatUserPreference WHERE userId IN (${CU});');
    ${['TRN_StatusHistory', 'TRN_Comment', 'TRN_Attachment', 'TRN_ApprovalRecord', 'TRN_DisposalRecord', 'TRN_Reassignment', 'TRN_Notification', 'TRN_ChecklistItem', 'TRN_TimeEntry'].map((t) => `DELETE FROM dbo.${t} WHERE instanceId IN (${I});`).join('\n')}
    DELETE FROM dbo.TRN_Notification WHERE userId IN (${U});
    DELETE FROM dbo.TRN_Session WHERE userId IN (${U});
    DELETE FROM dbo.TRN_TaskInstance WHERE id IN (${I});
    DELETE FROM dbo.TRN_Attachment WHERE taskId IN (${T}) OR uploadedById IN (${U});
    DELETE FROM dbo.TRN_TaskDependency WHERE taskId IN (${T}) OR blockedById IN (${T});
    DELETE FROM dbo.TRN_TaskAssignee WHERE taskId IN (${T}) OR userId IN (${U});
    DELETE FROM dbo.TRN_RecurrenceSeries WHERE taskId IN (${T});
    DELETE FROM dbo.TRN_TimeEntry WHERE userId IN (${U});
    DELETE FROM dbo.TRN_Comment WHERE authorId IN (${U});
    DELETE FROM dbo.TRN_StatusHistory WHERE actorId IN (${U});
    UPDATE dbo.TRN_Task SET parentId = NULL WHERE parentId IN (${T});
    UPDATE dbo.TRN_Task SET projectId = NULL WHERE projectId IN (${P}) AND id NOT IN (${T});
    DELETE FROM dbo.TRN_AuditLog WHERE actorId IN (${U})
      OR (entityType = 'Task' AND entityId IN (SELECT CAST(id AS NVARCHAR(20)) FROM (${T}) x))
      OR (entityType = 'User' AND entityId IN (SELECT CAST(id AS NVARCHAR(20)) FROM (${U}) x));
    DELETE FROM dbo.TRN_Task WHERE id IN (${T});
    DELETE FROM dbo.MST_ProjectMember WHERE projectId IN (${P}) OR userId IN (${U});
    DELETE FROM dbo.MST_Project WHERE id IN (${P});
    UPDATE dbo.MST_User SET managerId = NULL WHERE managerId IN (${U});
    DELETE FROM dbo.MST_User WHERE id IN (${U});
    DELETE FROM dbo.MST_Team WHERE id > ${snap.maxTeam} AND id NOT IN (SELECT teamId FROM dbo.MST_User WHERE teamId IS NOT NULL) AND id NOT IN (SELECT teamId FROM dbo.TRN_Task WHERE teamId IS NOT NULL);
    DELETE FROM dbo.MST_Category WHERE id > ${snap.maxCategory} AND id NOT IN (SELECT categoryId FROM dbo.TRN_Task WHERE categoryId IS NOT NULL);
    DELETE FROM dbo.MST_Department WHERE id > ${snap.maxDept}
      AND id NOT IN (SELECT departmentId FROM dbo.MST_User WHERE departmentId IS NOT NULL)
      AND id NOT IN (SELECT departmentId FROM dbo.MST_Team)
      AND id NOT IN (SELECT departmentId FROM dbo.TRN_Task WHERE departmentId IS NOT NULL);
    DELETE FROM dbo.MST_Setting;
    ${snap.settings.map((s) => `INSERT INTO dbo.MST_Setting ([key], [value]) VALUES (N'${s.key.replace(/'/g, "''")}', N'${String(s.value).replace(/'/g, "''")}');`).join('\n')}
    COMMIT;`;
  await p.$executeRawUnsafe(sql);
  const after = await realCounts(p, snap.maxUser);
  const left = Number((await p.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*) n FROM dbo.MST_User WHERE email LIKE '%@test.local'`))[0].n);
  const same = JSON.stringify(after) === JSON.stringify(snap.realCounts);
  console.log(`[tests] cleanup done. test users left: ${left}. real data ${same ? 'unchanged' : 'CHANGED'}:`, after);
  fs.rmSync(FILE, { force: true });
  fs.rmSync(path.resolve(__dirname, '..', '.test-uploads'), { recursive: true, force: true });
  await p.$disconnect();
}
