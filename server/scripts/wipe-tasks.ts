/**
 * Delete ALL projects and tasks (and everything that hangs off them: work items, recurring series, comments,
 * history, checklists, time logs, attachments, dependencies, notifications). User accounts, departments,
 * settings and the audit log are kept.
 *
 *   npx tsx scripts/wipe-tasks.ts --yes
 *
 * A JSON backup of everything deleted is written to ../backups/ first.
 */
import fs from 'fs';
import path from 'path';
import { audit } from '../src/lib/audit';
import { config } from '../src/lib/config';
import { prisma } from '../src/lib/db';

async function main() {
  if (!process.argv.includes('--yes')) { console.log('Refusing to run without --yes'); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve(__dirname, '..', '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const backup = {
    takenAt: new Date().toISOString(),
    projects: await prisma.project.findMany({ include: { members: true } }),
    tasks: await prisma.task.findMany({ include: { assignees: true, series: true, blockedBy: true } }),
    instances: await prisma.taskInstance.findMany({ include: { history: true, comments: true, checklist: true, timeEntries: true, approvals: true, disposal: true, reassignments: true } }),
    attachments: await prisma.attachment.findMany(),
    notifications: await prisma.notification.findMany(),
  };
  const file = path.join(dir, `tasks-backup-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`Backup written: ${file}`);

  const files = backup.attachments.map((a) => a.storedName);
  const counts = await prisma.$transaction(async (tx) => {
    const notifications = await tx.notification.deleteMany({});
    const tasks = await tx.task.deleteMany({}); // cascades: instances, series, history, comments, checklists, time, attachments, deps
    const projects = await tx.project.deleteMany({});
    return { notifications: notifications.count, tasks: tasks.count, projects: projects.count };
  }, { timeout: 120000 });
  let removed = 0;
  const uploadDir = path.resolve(__dirname, '..', config.UPLOAD_DIR ?? 'uploads');
  for (const f of files) { try { fs.unlinkSync(path.join(uploadDir, f)); removed++; } catch { /* already gone */ } }
  const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { id: 'asc' } });
  await audit(prisma, admin?.id ?? null, 'data.wipe_tasks', 'System', 'all', { ...counts, attachmentFiles: removed, backup: path.basename(file) });
  console.log(`Deleted ${counts.projects} projects, ${counts.tasks} tasks (with their work items), ${counts.notifications} notifications, ${removed} attachment files.`);
}

main().finally(() => prisma.$disconnect());
