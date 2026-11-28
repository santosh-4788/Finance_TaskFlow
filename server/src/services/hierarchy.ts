import { IS_MSSQL, type Db } from '../lib/db';

// Reporting tree queries. SQL Server: table MST_User, recursive CTEs need UNION ALL, so a depth limit guards against loops.

/** All users below `userId` in the reporting tree (any depth). */
export async function descendantIds(db: Db, userId: number): Promise<number[]> {
  const rows = IS_MSSQL
    ? await db.$queryRaw<{ id: number }[]>`
        WITH d AS (
          SELECT id, 1 AS depth FROM dbo.MST_User WHERE managerId = ${userId}
          UNION ALL
          SELECT u.id, d.depth + 1 FROM dbo.MST_User u JOIN d ON u.managerId = d.id WHERE d.depth < 50
        ) SELECT DISTINCT id FROM d`
    : await db.$queryRaw<{ id: number }[]>`
        WITH RECURSIVE d AS (
          SELECT id FROM "User" WHERE "managerId" = ${userId}
          UNION
          SELECT u.id FROM "User" u JOIN d ON u."managerId" = d.id
        ) SELECT id FROM d`;
  return rows.map((r) => r.id).filter((id) => id !== userId);
}

/** Chain of managers above `userId`, nearest first. */
export async function ancestorIds(db: Db, userId: number): Promise<number[]> {
  const rows = IS_MSSQL
    ? await db.$queryRaw<{ id: number; depth: number }[]>`
        WITH a AS (
          SELECT m.id, 1 AS depth FROM dbo.MST_User u JOIN dbo.MST_User m ON m.id = u.managerId WHERE u.id = ${userId}
          UNION ALL
          SELECT m.id, a.depth + 1 FROM a JOIN dbo.MST_User u ON u.id = a.id JOIN dbo.MST_User m ON m.id = u.managerId WHERE a.depth < 50
        ) SELECT id, MIN(depth) AS depth FROM a GROUP BY id ORDER BY MIN(depth)`
    : await db.$queryRaw<{ id: number; depth: number }[]>`
        WITH RECURSIVE a AS (
          SELECT m.id, 1 AS depth FROM "User" u JOIN "User" m ON m.id = u."managerId" WHERE u.id = ${userId}
          UNION
          SELECT m.id, a.depth + 1 FROM a JOIN "User" u ON u.id = a.id JOIN "User" m ON m.id = u."managerId"
        ) SELECT id, depth FROM a ORDER BY depth`;
  return rows.map((r) => r.id);
}

/** True if making `newManagerId` the manager of `userId` would create a reporting loop. */
export async function wouldCreateCycle(db: Db, userId: number, newManagerId: number): Promise<boolean> {
  if (userId === newManagerId) return true;
  return (await descendantIds(db, userId)).includes(newManagerId);
}

export interface TreeNode {
  id: number;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  departmentId: number | null;
  children: TreeNode[];
}

export function buildTree(
  users: { id: number; name: string; email: string; role: string; isActive: boolean; departmentId: number | null; managerId: number | null }[],
): TreeNode[] {
  const nodes = new Map<number, TreeNode>();
  for (const u of users) nodes.set(u.id, { id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive, departmentId: u.departmentId, children: [] });
  const roots: TreeNode[] = [];
  for (const u of users) {
    const n = nodes.get(u.id)!;
    const parent = u.managerId ? nodes.get(u.managerId) : undefined;
    (parent ? parent.children : roots).push(n);
  }
  return roots;
}
