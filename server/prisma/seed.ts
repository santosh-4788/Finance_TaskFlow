/**
 * Development seed. Creates departments, an org chart and a few realistic tasks THROUGH THE SAME SERVICES the
 * app uses (so permissions, instances, history, audit and notifications are all genuine rows).
 * Dashboards read these rows - nothing here is hard-coded into a screen.
 *
 *   npm run db:seed            -> org + sample tasks
 *   npm run db:seed -- --bare  -> org only (just the accounts)
 *
 * All seeded accounts use the password in SEED_PASSWORD below. DEVELOPMENT ONLY - never seed production
 * with this; create the first Super Administrator with `npm run db:seed -- --bare` and change the password.
 */
import bcrypt from 'bcryptjs';
import { DateTime } from 'luxon';
import { prisma } from '../src/lib/db';
import { orgTz } from '../src/lib/time';
import { Access, type Actor } from '../src/services/permissions';
import { performAction } from '../src/services/workflow';
import { createTask } from '../src/services/tasks';
import { generateAllOccurrences } from '../src/services/occurrences';
import { addDependency, createProject } from '../src/services/projects';

export const SEED_PASSWORD = process.env.SEED_PASSWORD || 'Passw0rd!';

async function user(data: { name: string; email: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE'; departmentId?: number; teamId?: number; managerId?: number; canAssign?: boolean }) {
  const passwordHash = await bcrypt.hash(SEED_PASSWORD, 10);
  return prisma.user.upsert({ where: { email: data.email }, create: { ...data, passwordHash }, update: {} });
}
const actorOf = (u: Awaited<ReturnType<typeof user>>): Actor => ({ id: u.id, name: u.name, email: u.email, role: u.role, canAssign: u.canAssign, canAssignCrossDept: u.canAssignCrossDept, departmentId: u.departmentId, managerId: u.managerId });

async function main() {
  const bare = process.argv.includes('--bare');
  const [ops, sales, hr] = await Promise.all(['Operations', 'Sales', 'Human Resources'].map((name) => prisma.department.upsert({ where: { name }, create: { name }, update: {} })));
  for (const [name, departmentId] of [['Field Ops', ops.id], ['Back Office', ops.id], ['Enterprise Sales', sales.id], ['Inside Sales', sales.id]] as const)
    await prisma.team.upsert({ where: { departmentId_name: { departmentId, name } }, create: { name, departmentId }, update: {} });
  for (const name of ['Operations', 'Compliance', 'Customer follow-up', 'Reporting', 'Admin']) await prisma.category.upsert({ where: { name }, create: { name }, update: {} });

  const root = await user({ name: 'System Administrator', email: 'admin@taskflow.local', role: 'SUPER_ADMIN' });
  if (bare) return console.log(`Created Super Administrator admin@taskflow.local (password: ${SEED_PASSWORD}). Change it after first sign-in.`);

  const head = await user({ name: 'Anita Desai', email: 'anita.desai@taskflow.local', role: 'ADMIN', departmentId: ops.id, managerId: undefined });
  const ravi = await user({ name: 'Ravi Kumar', email: 'ravi.kumar@taskflow.local', role: 'MANAGER', departmentId: ops.id, managerId: head.id });
  const meera = await user({ name: 'Meera Shah', email: 'meera.shah@taskflow.local', role: 'MANAGER', departmentId: sales.id, managerId: head.id });
  const priya = await user({ name: 'Priya Nair', email: 'priya.nair@taskflow.local', role: 'EMPLOYEE', departmentId: ops.id, managerId: ravi.id });
  const arjun = await user({ name: 'Arjun Mehta', email: 'arjun.mehta@taskflow.local', role: 'EMPLOYEE', departmentId: ops.id, managerId: ravi.id });
  const neha = await user({ name: 'Neha Iyer', email: 'neha.iyer@taskflow.local', role: 'EMPLOYEE', departmentId: sales.id, managerId: meera.id });
  const vikram = await user({ name: 'Vikram Rao', email: 'vikram.rao@taskflow.local', role: 'EMPLOYEE', departmentId: sales.id, managerId: meera.id });
  await user({ name: 'Sunita Patel', email: 'sunita.patel@taskflow.local', role: 'EMPLOYEE', departmentId: hr.id, managerId: head.id });
  void root;

  if (!(await prisma.project.count())) await seedProjects({ head, ravi, meera, priya, arjun, neha, vikram });
  if (await prisma.task.count({ where: { projectId: null } })) return console.log('Users ensured; tasks already exist - skipping sample tasks.');

  const now = DateTime.now().setZone(orgTz());
  const d = (days: number) => now.plus({ days }).toFormat('yyyy-LL-dd');
  const raviA = new Access(actorOf(ravi));
  const meeraA = new Access(actorOf(meera));
  const tomorrow = d(1);

  // One-time tasks in different lifecycle states
  const mk = (a: Access, assigneeIds: number[], title: string, due: number, extra: object = {}) =>
    createTask(a, { title, assigneeIds, type: 'ONE_TIME', startDate: d(0), startTime: '09:00', dueDate: d(due), dueTime: '18:00', saveAs: 'assign', priority: 'MEDIUM', description: '<p>Please complete this and add short remarks.</p>', ...extra } as any);
  const t1 = await mk(raviA, [priya.id], 'Reconcile last week’s dispatch register', 2, { priority: 'HIGH' });
  const t2 = await mk(raviA, [priya.id, arjun.id], 'Upload daily site photos', 1);
  const t3 = await mk(raviA, [arjun.id], 'Prepare vendor payment sheet', 0, { priority: 'CRITICAL' });
  const t4 = await mk(meeraA, [neha.id], 'Follow up with 10 pending leads', 3);
  await mk(meeraA, [neha.id], 'Draft quarterly pipeline summary', 7, { priority: 'LOW' });

  const inst = (taskId: number, userId: number) => prisma.taskInstance.findFirstOrThrow({ where: { taskId, assigneeId: userId } });
  const priyaA = new Access(actorOf(priya));
  const arjunA = new Access(actorOf(arjun));
  const nehaA = new Access(actorOf(neha));
  await performAction(priyaA, (await inst(t1, priya.id)).id, 'start', {});
  await performAction(arjunA, (await inst(t3, arjun.id)).id, 'start', {});
  const sub = await inst(t2, priya.id);
  await performAction(priyaA, sub.id, 'complete', { remarks: 'Uploaded all 24 photos.' });
  const done = await inst(t4, neha.id);
  await performAction(nehaA, done.id, 'complete', { remarks: 'Called all 10; 4 want a demo.' });
  await performAction(meeraA, done.id, 'approve', { remarks: 'Good - book the demos.' });

  // A recurring daily task: 9:00-10:00, 14 days
  await createTask(raviA, {
    title: 'Daily stock count and sign-off', assigneeIds: [priya.id], type: 'RECURRING', priority: 'MEDIUM', saveAs: 'assign', requiresApproval: true,
    description: '<p>Count closing stock and post the sheet.</p>',
    recurrence: { frequency: 'DAILY', interval: 1, startDate: tomorrow, endDate: d(15), startTime: '09:00', endTime: '10:00' },
  } as any);
  await createTask(raviA, {
    title: 'Monthly compliance checklist', assigneeIds: [arjun.id], type: 'RECURRING', priority: 'HIGH', saveAs: 'assign',
    recurrence: { frequency: 'MONTHLY', interval: 1, monthDay: -1, startDate: tomorrow, startTime: '11:00', endTime: '13:00' },
  } as any);
  await createTask(raviA, { title: 'Draft: Q4 audit prep', assigneeIds: [priya.id], saveAs: 'draft', type: 'ONE_TIME' } as any);

  const gen = await generateAllOccurrences();
  console.log(`Seeded. Occurrence generation: ${JSON.stringify(gen)}\nSign in with any @taskflow.local account, password: ${SEED_PASSWORD}`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });

/** Sample "Projects & Tasks" data: three projects with sub-tasks, dependencies and history spread over past weeks. */
async function seedProjects(u: Record<'head' | 'ravi' | 'meera' | 'priya' | 'arjun' | 'neha' | 'vikram', Awaited<ReturnType<typeof user>>>) {
  const now = DateTime.now().setZone(orgTz());
  const d = (days: number) => now.plus({ days }).toFormat('yyyy-LL-dd');
  const anita = new Access(actorOf(u.head));
  const meera = new Access(actorOf(u.meera));
  const as = (x: Awaited<ReturnType<typeof user>>) => new Access(actorOf(x));
  const everyone = [u.ravi, u.meera, u.priya, u.arjun, u.neha, u.vikram].map((x) => x.id);

  const mkt = await createProject(anita, { name: 'Marketing campaign', icon: 'megaphone', color: 'orange', status: 'ACTIVE', description: 'Spring campaign across digital and print.', startDate: d(-35), endDate: d(20), memberIds: everyone });
  const launch = await createProject(anita, { name: 'Product launch', icon: 'rocket', color: 'purple', status: 'ACTIVE', description: 'Launch of the new policy-tracking app.', startDate: d(-28), endDate: d(14), memberIds: everyone });
  const research = await createProject(meera, { name: 'Research study', icon: 'flask', color: 'teal', status: 'PLANNING', description: 'Customer interviews and a survey on the renewal experience.', startDate: d(-14), endDate: d(45), memberIds: [u.neha.id, u.vikram.id] });

  const mk = async (a: Access, projectId: number, assignee: number, title: string, priority: string, tags: string[], extra: object = {}) =>
    createTask(a, { title, assigneeIds: [assignee], type: 'ONE_TIME', startDate: d(0), startTime: '09:00', dueDate: d(10), dueTime: '18:00', saveAs: 'assign', priority, tags, projectId, ...extra } as any);
  const inst = (taskId: number) => prisma.taskInstance.findFirstOrThrow({ where: { taskId } });
  /** Rewrites dates so the history looks like it happened `weeksAgo` weeks back, finished `lateDays` after the due date. */
  const finish = async (taskId: number, assignee: Awaited<ReturnType<typeof user>>, reviewer: Access, weeksAgo: number, lateDays = 0) => {
    const i = await inst(taskId);
    await performAction(as(assignee), i.id, 'complete', { remarks: 'Done - details in the shared folder.' });
    await performAction(reviewer, i.id, 'approve', { remarks: 'Looks good.' });
    const completedAt = now.minus({ weeks: weeksAgo }).set({ hour: 10 }).toJSDate();
    const dueAt = new Date(completedAt.getTime() + (lateDays ? -lateDays * 864e5 : 864e5));
    await prisma.taskInstance.update({ where: { id: i.id }, data: { startAt: new Date(dueAt.getTime() - 7 * 864e5), dueAt, scheduledDate: DateTime.fromJSDate(dueAt, { zone: orgTz() }).toFormat('yyyy-LL-dd'), completedAt, approvedAt: completedAt } });
  };
  const overdue = async (taskId: number, days: number) => {
    const i = await inst(taskId);
    await prisma.taskInstance.update({ where: { id: i.id }, data: { startAt: now.minus({ days: days + 7 }).toJSDate(), dueAt: now.minus({ days }).toJSDate(), scheduledDate: d(-days) } });
  };

  // Marketing campaign
  const plan = await mk(anita, mkt, u.ravi.id, 'Develop advertising plan', 'MEDIUM', ['Marketing', 'Improvement']);
  const s1 = await mk(anita, mkt, u.priya.id, 'Shortlist ad channels', 'MEDIUM', ['Marketing'], { parentId: plan });
  const s2 = await mk(anita, mkt, u.arjun.id, 'Draft media budget', 'HIGH', ['Marketing', 'Finance'], { parentId: plan });
  const creative = await mk(anita, mkt, u.neha.id, 'Develop new creative assets', 'HIGH', ['Marketing', 'Branding', 'Improvement']);
  const audience = await mk(anita, mkt, u.neha.id, 'Define target audience', 'LOW', ['Marketing', 'Improvement']);
  const roi = await mk(anita, mkt, u.vikram.id, 'Report on marketing ROI', 'MEDIUM', ['Marketing', 'Improvement']);
  await finish(s1, u.priya, anita, 5);
  await finish(s2, u.arjun, anita, 5, 2);
  await finish(plan, u.ravi, anita, 4);
  await finish(audience, u.neha, anita, 4, 1);
  await finish(creative, u.neha, anita, 3, 3);
  await performAction(as(u.vikram), (await inst(roi)).id, 'start', {});
  await addDependency(anita, creative, audience);
  await addDependency(anita, roi, creative);

  // Product launch
  const video = await mk(anita, launch, u.arjun.id, 'Create product demo video', 'HIGH', ['Video production']);
  const positioning = await mk(anita, launch, u.neha.id, 'Create product positioning', 'HIGH', ['Branding']);
  const monitor = await mk(anita, launch, u.priya.id, 'Monitor launch performance', 'HIGH', ['Metrics']);
  const pressKit = await mk(anita, launch, u.vikram.id, 'Prepare press kit', 'MEDIUM', ['Branding', 'PR']);
  await finish(positioning, u.neha, anita, 2);
  await finish(video, u.arjun, anita, 1, 4);
  await performAction(as(u.priya), (await inst(monitor)).id, 'start', {});
  await overdue(pressKit, 3);
  await addDependency(anita, video, positioning);
  await addDependency(anita, monitor, video);
  await addDependency(anita, pressKit, positioning);

  // Research study
  const recruit = await mk(meera, research, u.neha.id, 'Recruit interview participants', 'MEDIUM', ['Research']);
  const guide = await mk(meera, research, u.vikram.id, 'Write interview guide', 'HIGH', ['Research']);
  const survey = await mk(meera, research, u.vikram.id, 'Run renewal survey', 'MEDIUM', ['Research', 'Metrics']);
  const synth = await mk(meera, research, u.neha.id, 'Synthesise findings', 'LOW', ['Research', 'Improvement']);
  await finish(guide, u.vikram, meera, 0);
  await performAction(as(u.neha), (await inst(recruit)).id, 'complete', { remarks: '12 participants booked.' }); // waiting for review
  await overdue(survey, 1);
  await addDependency(meera, synth, survey);
  await addDependency(meera, synth, recruit);
  console.log('Seeded sample projects: Marketing campaign, Product launch, Research study.');
}
