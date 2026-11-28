import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { dayOffset, firstInstance, login, mkOrg, mkUser, oneTime, daily, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, head: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client, b1: Client;
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const mkProject = async (c: Client, body: object) => {
  const r = await c.post('/api/projects', body);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.projectId as number;
};
const mkTask = async (c: Client, assignees: number[], over: object = {}) => {
  const r = await c.post('/api/tasks', oneTime(assignees, over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.taskId as number;
};

beforeAll(async () => {
  org = await mkOrg();
  [sup, head, mgrA, mgrB, a1, a2, b1] = await Promise.all([org.superU, org.head, org.mgrA, org.mgrB, org.a1, org.a2, org.b1].map(login));
});

describe('projects: create / edit / permissions', () => {
  it('a manager creates a project with members; validation rejects bad input', async () => {
    const pid = await mkProject(mgrA, { name: '  Marketing campaign ', icon: 'megaphone', color: 'orange', memberIds: [org.a1.id, org.a2.id], startDate: dayOffset(0), endDate: dayOffset(30) });
    const p = (await mgrA.get('/api/projects')).body.projects.find((x: any) => x.id === pid);
    expect(p).toMatchObject({ name: 'Marketing campaign', icon: 'megaphone', color: 'orange', status: 'ACTIVE', canManage: true, canContribute: true });
    expect(p.members.map((m: any) => m.id).sort()).toEqual([org.a1.id, org.a2.id].sort());

    expect((await mgrA.post('/api/projects', { name: '' })).status).toBe(400);
    expect((await mgrA.post('/api/projects', { name: 'x', icon: 'not-an-icon' })).status).toBe(400);
    expect((await mgrA.post('/api/projects', { name: 'x', startDate: dayOffset(5), endDate: dayOffset(1) })).status).toBe(400);
    // mgrA may not add someone outside their reporting line
    expect((await mgrA.post('/api/projects', { name: 'x', memberIds: [org.b1.id] })).status).toBe(403);
  });

  it('an employee without assign rights cannot create projects', async () => {
    expect((await a1.post('/api/projects', { name: 'Mine' })).status).toBe(403);
  });

  it('only the owner (or super admin) can edit, archive or delete a project', async () => {
    const pid = await mkProject(mgrA, { name: 'Ownership', memberIds: [org.a1.id] });
    expect((await a1.patch(`/api/projects/${pid}`, { name: 'Hijack' })).status).toBe(403);
    expect((await mgrB.patch(`/api/projects/${pid}`, { name: 'Hijack' })).status).toBe(404); // not even visible
    expect((await mgrA.patch(`/api/projects/${pid}`, { status: 'ON_HOLD', description: 'Paused for Q4' })).status).toBe(200);
    expect((await sup.patch(`/api/projects/${pid}`, { status: 'ACTIVE' })).status).toBe(200);
    expect((await a1.del(`/api/projects/${pid}`)).status).toBe(403);
    // archived projects are hidden by default and accept no new tasks
    expect((await mgrA.patch(`/api/projects/${pid}`, { archived: true })).status).toBe(200);
    expect((await mgrA.get('/api/projects')).body.projects.some((x: any) => x.id === pid)).toBe(false);
    expect((await mgrA.get('/api/projects?includeArchived=true')).body.projects.some((x: any) => x.id === pid)).toBe(true);
    const r = await mgrA.post('/api/tasks', oneTime([org.a1.id], { projectId: pid }));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/archived/);
  });

  it('a project is visible to its owner, members and assignees of its tasks - nobody else', async () => {
    const pid = await mkProject(mgrA, { name: `Visibility ${Date.now()}`, memberIds: [org.a1.id, org.a2.id] });
    await mkTask(mgrA, [org.a2.id], { projectId: pid });
    const sees = async (c: Client) => (await c.get('/api/projects')).body.projects.some((x: any) => x.id === pid);
    expect(await sees(mgrA)).toBe(true);
    expect(await sees(a1)).toBe(true); // member
    expect(await sees(a2)).toBe(true); // has a task in it
    expect(await sees(sup)).toBe(true);
    expect(await sees(mgrB)).toBe(false);
    expect(await sees(b1)).toBe(false);
    expect(await sees(head)).toBe(false); // being higher in the hierarchy does not grant access
  });

  it('deleting a project keeps its tasks (they become "no project")', async () => {
    const pid = await mkProject(mgrA, { name: 'To delete', memberIds: [org.a1.id] });
    const t = await mkTask(mgrA, [org.a1.id], { projectId: pid });
    expect((await mgrA.del(`/api/projects/${pid}`)).status).toBe(200);
    expect(await prisma.project.findUnique({ where: { id: pid } })).toBeNull();
    expect((await prisma.task.findUniqueOrThrow({ where: { id: t } })).projectId).toBeNull();
    expect(await prisma.taskInstance.count({ where: { taskId: t } })).toBe(1);
  });
});

describe('project tasks: placement, sub-tasks, privacy', () => {
  it('only owners/members can put tasks into a project', async () => {
    const pid = await mkProject(mgrA, { name: 'Members only' });
    const r = await mgrB.post('/api/tasks', oneTime([org.b1.id], { projectId: pid }));
    expect(r.status).toBe(403);
    expect((await mgrA.post('/api/tasks', oneTime([org.a1.id], { projectId: 999999 }))).status).toBe(403); // unknown project: no create right there
  });

  it('sub-tasks inherit the parent project, are one level deep and move with the parent', async () => {
    const p1 = await mkProject(mgrA, { name: 'Sub P1', memberIds: [org.a1.id] });
    const p2 = await mkProject(mgrA, { name: 'Sub P2', memberIds: [org.a1.id] });
    const parent = await mkTask(mgrA, [org.a1.id], { projectId: p1, title: 'Develop advertising plan' });
    const child = await mkTask(mgrA, [org.a1.id], { parentId: parent, title: 'Research channels' });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: child } })).toMatchObject({ projectId: p1, parentId: parent });

    // parent in a different project -> rejected; grandchild -> rejected
    expect((await mgrA.post('/api/tasks', oneTime([org.a1.id], { projectId: p2, parentId: parent }))).status).toBe(400);
    expect((await mgrA.post('/api/tasks', oneTime([org.a1.id], { parentId: child }))).status).toBe(400);

    // moving the parent carries the sub-task along
    expect((await mgrA.put(`/api/tasks/${parent}/project`, { projectId: p2 })).status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: child } })).projectId).toBe(p2);
    // a parent cannot become a sub-task; a task cannot be its own parent
    const other = await mkTask(mgrA, [org.a1.id], { projectId: p2 });
    expect((await mgrA.put(`/api/tasks/${parent}/project`, { projectId: p2, parentId: other })).status).toBe(400);
    expect((await mgrA.put(`/api/tasks/${other}/project`, { projectId: p2, parentId: other })).status).toBe(400);

    const rel = (await mgrA.get(`/api/tasks/${parent}/relations`)).body;
    expect(rel.project.id).toBe(p2);
    expect(rel.subtasks.map((s: any) => s.id)).toEqual([child]);
    const rows = (await mgrA.get(`/api/projects/tasks?projectId=${p2}`)).body.items;
    expect(rows.find((r: any) => r.taskId === parent).subtaskCount).toBe(1);
    expect(rows.find((r: any) => r.taskId === child).parentTaskId).toBe(parent);
  });

  it('only the assigner can move a task between projects', async () => {
    const pid = await mkProject(mgrA, { name: 'Move perms', memberIds: [org.a1.id] });
    const t = await mkTask(mgrA, [org.a1.id]);
    expect((await a1.put(`/api/tasks/${t}/project`, { projectId: pid })).status).toBe(403);
    expect((await mgrB.put(`/api/tasks/${t}/project`, { projectId: pid })).status).toBe(404);
    expect((await mgrA.put(`/api/tasks/${t}/project`, { projectId: pid })).status).toBe(200);
    expect((await mgrA.put(`/api/tasks/${t}/project`, { projectId: null })).status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: t } })).projectId).toBeNull();
  });

  it('task privacy still applies inside a project', async () => {
    const pid = await mkProject(mgrA, { name: 'Privacy', memberIds: [org.a1.id, org.a2.id] });
    const t1 = await mkTask(mgrA, [org.a1.id], { projectId: pid, title: 'Secret for a1' });
    const t2 = await mkTask(mgrA, [org.a2.id], { projectId: pid, title: 'Secret for a2' });
    const titles = async (c: Client) => (await c.get(`/api/projects/tasks?projectId=${pid}`)).body.items.map((i: any) => i.title).sort();
    expect(await titles(mgrA)).toEqual(['Secret for a1', 'Secret for a2']);
    expect(await titles(a1)).toEqual(['Secret for a1']);
    expect(await titles(a2)).toEqual(['Secret for a2']);
    expect((await mgrB.get(`/api/projects/tasks?projectId=${pid}`)).status).toBe(404);

    // a dependency on a task the viewer cannot see is reported without its title
    expect((await mgrA.post(`/api/tasks/${t1}/dependencies`, { blockedById: t2 })).status).toBe(201);
    const row = (await a1.get(`/api/projects/tasks?projectId=${pid}`)).body.items[0];
    expect(row.blockedBy).toEqual([expect.objectContaining({ taskId: t2, restricted: true, title: 'Restricted task' })]);
    expect(JSON.stringify(row)).not.toContain('Secret for a2');
  });

  it('drafts and future recurring occurrences do not appear in a project', async () => {
    const pid = await mkProject(mgrA, { name: 'Drafts', memberIds: [org.a1.id] });
    const r = await mgrA.post('/api/tasks', { title: 'Draft in project', assigneeIds: [org.a1.id], saveAs: 'draft', type: 'ONE_TIME', projectId: pid });
    expect(r.status).toBe(201);
    const rec = await mgrA.post('/api/tasks', daily([org.a1.id], 0, 10, { projectId: pid, title: 'Daily standup notes' }));
    expect(rec.status).toBe(201);
    const items = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items;
    expect(items.map((i: any) => i.title)).toEqual(['Daily standup notes']); // only today's occurrence
    expect((await prisma.task.findUniqueOrThrow({ where: { id: r.body.taskId } })).projectId).toBe(pid); // draft keeps its project
  });
});

describe('dependencies: blocked by / is blocking', () => {
  it('adds, reports and removes dependencies; rejects self, duplicate and circular links', async () => {
    const pid = await mkProject(mgrA, { name: 'Deps', memberIds: [org.a1.id, org.a2.id] });
    const plan = await mkTask(mgrA, [org.a1.id], { projectId: pid, title: 'Plan' });
    const build = await mkTask(mgrA, [org.a1.id], { projectId: pid, title: 'Build' });
    const ship = await mkTask(mgrA, [org.a2.id], { projectId: pid, title: 'Ship' });

    expect((await mgrA.post(`/api/tasks/${build}/dependencies`, { blockedById: plan })).status).toBe(201);
    expect((await mgrA.post(`/api/tasks/${ship}/dependencies`, { blockedById: build })).status).toBe(201);
    expect((await mgrA.post(`/api/tasks/${build}/dependencies`, { blockedById: build })).status).toBe(400);
    expect((await mgrA.post(`/api/tasks/${build}/dependencies`, { blockedById: plan })).status).toBe(409);
    const loop = await mgrA.post(`/api/tasks/${plan}/dependencies`, { blockedById: ship }); // ship -> build -> plan -> ship
    expect(loop.status).toBe(409);
    expect(loop.body.error.message).toMatch(/circular/);
    // the assignee cannot edit dependencies
    expect((await a1.post(`/api/tasks/${plan}/dependencies`, { blockedById: ship })).status).toBe(403);

    const rows = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items;
    const row = (t: number) => rows.find((r: any) => r.taskId === t);
    expect(row(build).blockedBy.map((b: any) => b.taskId)).toEqual([plan]);
    expect(row(build).blocking.map((b: any) => b.taskId)).toEqual([ship]);
    expect(row(build).blocked).toBe(true);
    expect(row(plan).blocked).toBe(false);

    // finishing the blocker unblocks the dependent task
    const pi = await firstInstance(plan);
    await act(a1, pi.id, 'complete', { remarks: 'done' });
    await act(mgrA, pi.id, 'approve');
    const after = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items.find((r: any) => r.taskId === build);
    expect(after.blocked).toBe(false);
    expect(after.blockedBy[0].done).toBe(true);

    const del = await mgrA.del(`/api/tasks/${ship}/dependencies/${build}`);
    expect(del.status).toBe(200);
    expect(del.body.blockedBy).toEqual([]);
    expect((await mgrA.del(`/api/tasks/${ship}/dependencies/${build}`)).status).toBe(404);
  });
});

describe('project views + insights reflect real data', () => {
  let pid: number;
  const ins: Record<string, number> = {};
  beforeAll(async () => {
    pid = await mkProject(mgrA, { name: 'Insights', memberIds: [org.a1.id, org.a2.id] });
    const mk = async (k: string, who: number, over: object) => { ins[k] = (await firstInstance(await mkTask(mgrA, [who], { projectId: pid, title: k, ...over }))).id; };
    await mk('done-on-time', org.a1.id, { priority: 'MEDIUM', tags: ['Marketing'] });
    await mk('done-late', org.a1.id, { priority: 'HIGH', tags: ['Marketing', 'Branding'] });
    await mk('in-progress', org.a1.id, { priority: 'HIGH' });
    await mk('overdue-open', org.a2.id, { priority: 'LOW' });
    await mk('review', org.a2.id, { priority: 'CRITICAL' });
    await mk('cancelled', org.a2.id, {});
    await act(a1, ins['done-on-time'], 'complete', { remarks: 'ok' });
    await act(mgrA, ins['done-on-time'], 'approve');
    await act(a1, ins['done-late'], 'complete', { remarks: 'ok' });
    await act(mgrA, ins['done-late'], 'approve');
    // done-late was due 2 days before it was completed
    const late = await prisma.taskInstance.findUniqueOrThrow({ where: { id: ins['done-late'] } });
    await prisma.taskInstance.update({ where: { id: late.id }, data: { startAt: new Date(late.completedAt!.getTime() - 5 * 864e5), dueAt: new Date(late.completedAt!.getTime() - 2 * 864e5) } });
    await act(a1, ins['in-progress'], 'start');
    await prisma.taskInstance.update({ where: { id: ins['overdue-open'] }, data: { startAt: new Date(Date.now() - 6 * 864e5), dueAt: new Date(Date.now() - 4 * 864e5) } });
    await act(a2, ins.review, 'complete', { remarks: 'please check' });
    await act(mgrA, ins.cancelled, 'cancel', { remarks: 'not needed' });
  });

  it('project list shows completion counts (cancelled work excluded)', async () => {
    const p = (await mgrA.get('/api/projects')).body.projects.find((x: any) => x.id === pid);
    expect(p.stats).toEqual({ total: 5, done: 2, inProgress: 1, overdue: 1 });
  });

  it('task rows carry status groups and filter by group / priority / tag / assignee / text', async () => {
    const get = async (qs: string) => (await mgrA.get(`/api/projects/tasks?projectId=${pid}${qs}`)).body.items.map((i: any) => i.title).sort();
    const all = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items;
    expect(Object.fromEntries(all.map((i: any) => [i.title, i.group]))).toEqual({ 'done-on-time': 'DONE', 'done-late': 'DONE', 'in-progress': 'IN_PROGRESS', 'overdue-open': 'TODO', review: 'REVIEW' });
    expect(await get('&includeClosed=true')).toContain('cancelled');
    expect(await get('&group=DONE')).toEqual(['done-late', 'done-on-time']);
    expect(await get('&priority=HIGH,CRITICAL')).toEqual(['done-late', 'in-progress', 'review']);
    expect(await get('&tag=Branding')).toEqual(['done-late']);
    expect(await get(`&assigneeId=${org.a2.id}`)).toEqual(['overdue-open', 'review']);
    expect(await get('&q=late')).toEqual(['done-late']);
    expect(all.every((i: any) => i.project.id === pid)).toBe(true);
  });

  it('weekly throughput, average delay by team and load per person', async () => {
    const d = (await mgrA.get(`/api/projects/insights?projectId=${pid}&weeks=4`)).body;
    expect(d.weeks).toHaveLength(4);
    const team = org.dept.name;
    // both finished tasks were completed this week, by a1 (org.dept)
    expect(d.throughput).toEqual([{ team, counts: [0, 0, 0, 2], total: 2 }]);
    // org.dept: on-time 0d + late 2d -> avg 1.0 ; a2 is in org.dept too: overdue-open ~4d
    const row = d.delay.find((x: any) => x.team === team);
    expect(row.total).toBe(3);
    expect(row.late).toBe(2);
    expect(row.avgDelayDays).toBeCloseTo((0 + 2 + 4) / 3, 0);
    const load = Object.fromEntries(d.load.map((l: any) => [l.user.name, l]));
    expect(load.EmpA1).toMatchObject({ open: 1, inProgress: 1, review: 0, overdue: 0, high: 1 });
    expect(load.EmpA2).toMatchObject({ open: 2, inProgress: 0, review: 1, overdue: 1, high: 1 });
  });

  it('insights only count work the viewer can see', async () => {
    const d = (await a1.get(`/api/projects/insights?projectId=${pid}`)).body;
    expect(d.load.map((l: any) => l.user.name)).toEqual(['EmpA1']);
    expect((await mgrB.get(`/api/projects/insights?projectId=${pid}`)).status).toBe(404);
  });

  it('a team leader in the project can add tasks for its team members', async () => {
    const emp = await mkUser('Assigner', 'EMPLOYEE', { managerId: org.mgrA.id, departmentId: org.dept.id, canAssign: true });
    await prisma.projectMember.create({ data: { projectId: pid, userId: emp.id, role: 'LEAD' } });
    const c = await login(emp);
    const r = await c.post('/api/tasks', oneTime([org.a1.id], { projectId: pid, title: 'From a member' }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });
});
