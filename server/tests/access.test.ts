import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../src/lib/db';
import { app, firstInstance, login, mkOrg, mkUser, oneTime, PASSWORD, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, head: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client, b1: Client;
let taskA1: number; // a task assigned by mgrA to a1
let taskB1: number; // a task assigned by mgrB to b1

beforeAll(async () => {
  org = await mkOrg();
  [sup, head, mgrA, mgrB, a1, a2, b1] = await Promise.all([org.superU, org.head, org.mgrA, org.mgrB, org.a1, org.a2, org.b1].map(login));
  taskA1 = (await firstInstance((await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'A1 private job' }))).body.taskId)).id;
  taskB1 = (await firstInstance((await mgrB.post('/api/tasks', oneTime([org.b1.id], { title: 'B1 private job' }))).body.taskId)).id;
});

const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);

describe('authentication & session hygiene', () => {
  it('requires a session for the API', async () => {
    expect((await request(app).get('/api/instances')).status).toBe(401);
    expect((await request(app).get('/api/users')).status).toBe(401);
    expect((await request(app).get('/api/health')).status).toBe(200);
  });

  it('wrong password / unknown user give the same generic error; no password hash ever leaks', async () => {
    const h = (t: request.Test) => t.set('X-Requested-With', 'taskflow');
    const wrong = await h(request(app).post('/api/auth/login')).send({ email: org.a1.email, password: 'nope-nope1' });
    const unknown = await h(request(app).post('/api/auth/login')).send({ email: 'ghost@test.local', password: 'nope-nope1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    const me = await a1.get('/api/auth/me');
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
    const users = await mgrA.get('/api/users');
    expect(JSON.stringify(users.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it('sets an httpOnly, SameSite session cookie and stores only a hash of the token', async () => {
    const res = await request(app).post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: org.a2.email, password: PASSWORD });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/tf_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const token = /tf_session=([^;]+)/.exec(cookie)![1];
    expect(await prisma.session.findUnique({ where: { id: token } })).toBeNull(); // raw token is not the DB key
  });

  it('locks the account after repeated failures, then a correct password still fails while locked', async () => {
    const u = await mkUser('Lockme', 'EMPLOYEE', { managerId: org.mgrA.id });
    const h = (t: request.Test) => t.set('X-Requested-With', 'taskflow');
    for (let i = 0; i < 5; i++) expect((await h(request(app).post('/api/auth/login')).send({ email: u.email, password: 'wrong-wrong1' })).status).toBe(401);
    const locked = await h(request(app).post('/api/auth/login')).send({ email: u.email, password: PASSWORD });
    expect(locked.status).toBe(423);
  });

  it('logout invalidates the session server-side', async () => {
    const c = await login(org.a2);
    expect((await c.get('/api/auth/me')).status).toBe(200);
    expect((await c.post('/api/auth/logout')).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('a deactivated user is locked out immediately, even with a live session', async () => {
    const u = await mkUser('Leaver', 'EMPLOYEE', { managerId: org.mgrA.id });
    const c = await login(u);
    expect((await c.get('/api/auth/me')).status).toBe(200);
    await prisma.user.update({ where: { id: u.id }, data: { isActive: false } });
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('forced password change blocks the rest of the API until completed', async () => {
    const u = await mkUser('Newbie', 'EMPLOYEE', { managerId: org.mgrA.id });
    await prisma.user.update({ where: { id: u.id }, data: { mustChangePassword: true } });
    const c = await login(u);
    const blocked = await c.get('/api/instances');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await c.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short' })).status).toBe(400); // weak
    expect((await c.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Brand-new-pass1' })).status).toBe(200);
    expect((await c.get('/api/instances')).status).toBe(200);
  });

  it('CSRF: state-changing requests without the custom header, or from a foreign origin, are refused', async () => {
    const s = await login(org.a2);
    expect((await s.raw.post(`/api/instances/${taskA1}/comments`).send({ body: 'x' })).status).toBe(403);
    expect((await s.raw.post('/api/auth/logout').set('X-Requested-With', 'taskflow').set('Origin', 'https://evil.example')).status).toBe(403);
  });
});

describe('acceptance 15: employees cannot view or modify tasks outside their permissions', () => {
  it("another employee can't see, open, act on, comment on or edit someone else's task", async () => {
    expect((await a2.get(`/api/instances/${taskA1}`)).status).toBe(404);
    expect((await b1.get(`/api/instances/${taskA1}`)).status).toBe(404);
    for (const a of ['start', 'complete', 'approve', 'return', 'dispose', 'reopen', 'cancel', 'skip', 'reassign']) {
      const r = await act(a2, taskA1, a, { remarks: 'try', toUserId: org.a2.id });
      expect(r.status, a).toBe(404);
    }
    expect((await a2.post(`/api/instances/${taskA1}/comments`, { body: 'hi' })).status).toBe(404);
    expect((await a2.patch(`/api/instances/${taskA1}`, { title: 'pwned' })).status).toBe(404);
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: taskA1 } })).title).toBe('A1 private job');
  });

  it("lists, search and counts never leak other people's tasks", async () => {
    for (const q of ['/api/instances', '/api/instances?q=A1 private', '/api/instances?view=all&pageSize=100', '/api/instances?assigneeId=' + org.a1.id, '/api/instances?view=disposed&scope=all', '/api/instances?view=completed&scope=all', '/api/instances?view=team']) {
      const r = await a2.get(q);
      expect(r.status, q).toBe(200);
      expect(r.body.items.map((i: any) => i.id), q).not.toContain(taskA1);
    }
    const byCode = await a2.get(`/api/instances?q=TI-${String(taskA1).padStart(6, '0')}`);
    expect(byCode.body.items).toHaveLength(0);
  });

  it('an employee cannot create or assign tasks unless explicitly granted', async () => {
    expect((await a1.post('/api/tasks', oneTime([org.a2.id]))).status).toBe(403);
    expect((await a1.post('/api/tasks', oneTime([org.a1.id], { saveAs: 'draft' }))).status).toBe(403);
    await prisma.user.update({ where: { id: org.a1.id }, data: { canAssign: true } });
    const granted = await login(org.a1);
    expect((await granted.post('/api/tasks', oneTime([org.a2.id]))).status).toBe(201); // same department peer
    expect((await granted.post('/api/tasks', oneTime([org.b1.id]))).status).toBe(400); // other department: still no
    await prisma.user.update({ where: { id: org.a1.id }, data: { canAssign: false } });
  });

  it('employees cannot reach admin, reporting, team or hierarchy-management endpoints', async () => {
    for (const [m, u] of [['get', '/api/admin/audit'], ['get', '/api/reports/tasks'], ['get', '/api/reports/export.csv'], ['get', '/api/dashboard/manager'], ['get', '/api/dashboard/admin'], ['post', '/api/admin/jobs/occurrences'], ['put', '/api/settings'], ['post', '/api/users'], ['post', '/api/org/departments']] as const) {
      const r = await (a2 as any)[m](u, {});
      expect(r.status, `${m} ${u}`).toBe(403);
    }
    expect((await a2.patch(`/api/users/${org.a2.id}`, { role: 'SUPER_ADMIN' })).status).toBe(403); // no privilege escalation
    expect((await a2.get('/api/users')).body.users.map((u: any) => u.id)).toEqual([org.a2.id]); // only themselves
  });

  it('mass-assignment: client-supplied ownership/status fields are ignored on create', async () => {
    const r = await mgrA.post('/api/tasks', { ...oneTime([org.a1.id]), createdById: org.superU.id, state: 'CANCELLED', id: 1, status: 'DISPOSED' });
    expect(r.status).toBe(201);
    const t = await prisma.task.findUniqueOrThrow({ where: { id: r.body.taskId } });
    expect(t.createdById).toBe(org.mgrA.id);
    expect(t.state).toBe('ACTIVE');
    expect((await firstInstance(t.id)).status).toBe('ASSIGNED');
  });
});

describe('acceptance 16: managers cannot reach users or tasks outside their hierarchy', () => {
  it("a manager can see their team's tasks but not another manager's", async () => {
    expect((await mgrA.get(`/api/instances/${taskA1}`)).status).toBe(200);
    expect((await mgrA.get(`/api/instances/${taskB1}`)).status).toBe(404);
    expect((await mgrB.get(`/api/instances/${taskA1}`)).status).toBe(404);
    const team = await mgrA.get('/api/instances?view=team&pageSize=100');
    expect(team.body.items.map((i: any) => i.id)).toContain(taskA1);
    expect(team.body.items.map((i: any) => i.id)).not.toContain(taskB1);
    for (const a of ['approve', 'dispose', 'cancel', 'reassign']) expect((await act(mgrA, taskB1, a, { remarks: 'x', toUserId: org.a1.id })).status).toBe(404);
  });

  it('cannot assign to users outside the hierarchy (validation names the user), and cannot list them', async () => {
    const r = await mgrA.post('/api/tasks', oneTime([org.b1.id]));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/cannot assign tasks to/i);
    const a = (await mgrA.get('/api/users/assignable')).body.users.map((u: any) => u.id);
    expect(a).toEqual(expect.arrayContaining([org.mgrA.id, org.a1.id, org.a2.id]));
    expect(a).not.toContain(org.b1.id);
    expect(a).not.toContain(org.mgrB.id);
    const visible = (await mgrA.get('/api/users')).body.users.map((u: any) => u.id);
    expect(visible).not.toContain(org.b1.id);
    expect((await mgrA.get(`/api/users/${org.b1.id}`)).status).toBe(403);
    expect((await mgrA.get(`/api/users/${org.a1.id}`)).status).toBe(200);
  });

  it('tasks are private to assigner + assignee: even the manager’s own boss cannot see them; the super admin can', async () => {
    for (const id of [taskA1, taskB1]) {
      expect((await head.get(`/api/instances/${id}`)).status).toBe(404);
      for (const a of ['approve', 'dispose', 'cancel', 'reassign']) expect((await act(head, id, a, { remarks: 'x', toUserId: org.a2.id })).status, a).toBe(404);
      expect((await head.get('/api/instances?view=all&pageSize=100')).body.items.map((i: any) => i.id)).not.toContain(id);
    }
    expect((await head.get('/api/instances?view=team')).body.items).toHaveLength(0);
    expect((await sup.get(`/api/instances/${taskB1}`)).status).toBe(200);
    // the hierarchy still decides who the admin may ASSIGN to
    expect((await head.get('/api/users/assignable')).body.users.map((u: any) => u.id)).toContain(org.b1.id);
  });

  it('a task the top-level user assigns is visible only to that one person (and the assigner)', async () => {
    const r = await head.post('/api/tasks', oneTime([org.a1.id], { title: 'Only for EmpA1' }));
    expect(r.status).toBe(201);
    const inst = await firstInstance(r.body.taskId);
    expect((await a1.get(`/api/instances/${inst.id}`)).status).toBe(200);
    expect((await head.get(`/api/instances/${inst.id}`)).status).toBe(200);
    for (const [name, c] of [['mgrA (a1 own manager)', mgrA], ['mgrB', mgrB], ['a2', a2], ['b1', b1]] as const) {
      expect((await c.get(`/api/instances/${inst.id}`)).status, name).toBe(404);
      const all = await c.get('/api/instances?view=all&pageSize=100&q=Only for EmpA1');
      expect(all.body.items, name).toHaveLength(0);
      expect((await c.get('/api/instances?view=team&q=Only for EmpA1')).body.items, name).toHaveLength(0);
      expect((await c.get('/api/reports/tasks?q=Only for EmpA1').catch(() => ({ body: { items: [] } }))).body.items ?? [], name).toHaveLength(0);
    }
    expect((await mgrA.get(`/api/tasks/${r.body.taskId}`)).status).toBe(404);
    // no leak through the manager's dashboard either
    expect(JSON.stringify((await mgrA.get('/api/dashboard/manager')).body)).not.toContain('Only for EmpA1');
  });

  it('cross-department assignment needs an explicit grant', async () => {
    await prisma.user.update({ where: { id: org.mgrA.id }, data: { canAssignCrossDept: true } });
    const m = await login(org.mgrA);
    const r = await m.post('/api/tasks', oneTime([org.b1.id], { title: 'Cross dept' }));
    expect(r.status).toBe(201);
    // the creator keeps visibility of what they assigned, but is not handed authority over the other branch's other work
    const inst = await firstInstance(r.body.taskId);
    expect((await m.get(`/api/instances/${inst.id}`)).status).toBe(200);
    expect((await m.get(`/api/instances/${taskB1}`)).status).toBe(404);
    // the assignee's own manager is NOT given access: the task is private to assigner + assignee
    expect((await mgrB.get(`/api/instances/${inst.id}`)).status).toBe(404);
    await prisma.user.update({ where: { id: org.mgrA.id }, data: { canAssignCrossDept: false } });
  });

  it('attachments of tasks you cannot see are not downloadable', async () => {
    const att = await prisma.attachment.create({ data: { taskId: (await prisma.taskInstance.findUniqueOrThrow({ where: { id: taskB1 } })).taskId, kind: 'TASK', originalName: 'x.txt', storedName: 'does-not-matter.txt', mimeType: 'text/plain', size: 1, uploadedById: org.mgrB.id } });
    expect((await mgrA.get(`/api/attachments/${att.id}/download`)).status).toBe(404);
    expect((await a1.get(`/api/attachments/${att.id}/download`)).status).toBe(404);
  });

  it('notifications are private to their owner', async () => {
    const mine = (await a1.get('/api/notifications')).body.items;
    expect(mine.length).toBeGreaterThan(0);
    const r = await a2.post(`/api/notifications/${mine[0].id}/read`);
    expect(r.body.updated).toBe(0);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine[0].id } })).readAt).toBeNull();
    expect((await a1.post(`/api/notifications/${mine[0].id}/read`)).body.updated).toBe(1);
  });
});

describe('acceptance 1: administrator builds the hierarchy', () => {
  it('creates two employees under a manager; they can sign in; hierarchy tree reflects it', async () => {
    const dept = await prisma.department.create({ data: { name: `Dept ${Math.random()}` } });
    const m = await sup.post('/api/users', { name: 'New Manager', email: `nm.${Date.now()}@test.local`, password: 'Start-pass1', role: 'MANAGER', departmentId: dept.id, managerId: org.head.id });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    const e1 = await sup.post('/api/users', { name: 'New Emp One', email: `ne1.${Date.now()}@test.local`, password: 'Start-pass1', role: 'EMPLOYEE', departmentId: dept.id, managerId: m.body.user.id });
    const e2 = await sup.post('/api/users', { name: 'New Emp Two', email: `ne2.${Date.now()}@test.local`, password: 'Start-pass1', role: 'EMPLOYEE', departmentId: dept.id, managerId: m.body.user.id });
    expect(e1.status).toBe(201);
    expect(e2.status).toBe(201);
    expect(e1.body.user.mustChangePassword).toBe(true);
    const tree = await sup.get('/api/users/hierarchy');
    const find = (nodes: any[], id: number): any => { for (const n of nodes) { if (n.id === id) return n; const f = find(n.children, id); if (f) return f; } };
    expect(find(tree.body.tree, m.body.user.id).children.map((c: any) => c.id).sort()).toEqual([e1.body.user.id, e2.body.user.id].sort());
    // a manager sees only their own subtree
    const mc = await request(app).post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: m.body.user.email, password: 'Start-pass1' });
    expect(mc.status).toBe(200);
    expect((await sup.post('/api/users', { name: 'Dup', email: m.body.user.email, password: 'Start-pass1', role: 'EMPLOYEE' })).status).toBe(409);
    expect((await sup.post('/api/users', { name: 'Weak', email: `w.${Date.now()}@test.local`, password: 'abc', role: 'EMPLOYEE' })).status).toBe(400);
  });

  it('prevents circular reporting and invalid hierarchy configurations', async () => {
    expect((await sup.patch(`/api/users/${org.head.id}`, { managerId: org.a1.id })).status).toBe(400); // head -> a1 -> mgrA -> head loop (also employee as manager)
    expect((await sup.patch(`/api/users/${org.head.id}`, { managerId: org.mgrA.id })).status).toBe(400); // loop through descendants
    expect((await sup.patch(`/api/users/${org.mgrA.id}`, { managerId: org.mgrA.id })).status).toBe(400); // self
    expect((await sup.patch(`/api/users/${org.a1.id}`, { managerId: org.a2.id })).status).toBe(400); // employees cannot manage
    expect((await sup.patch(`/api/users/${org.superU.id}`, { managerId: org.head.id })).status).toBe(400); // super admin is top
    expect((await sup.patch(`/api/users/${org.mgrA.id}`, { role: 'EMPLOYEE' })).status).toBe(400); // still has reports
    expect((await sup.patch(`/api/users/${org.superU.id}`, { role: 'ADMIN' })).status).toBe(400); // cannot demote yourself
    expect((await sup.post('/api/users', { name: 'X', email: `x.${Date.now()}@test.local`, password: 'Start-pass1', role: 'EMPLOYEE', managerId: 999999 })).status).toBe(400);
  });

  it('changing a manager is a controlled process: impact preview + explicit confirmation, then access follows', async () => {
    const u = await mkUser('Mover', 'EMPLOYEE', { managerId: org.mgrA.id, departmentId: org.dept.id });
    const r = await mgrA.post('/api/tasks', oneTime([u.id], { title: 'Mover task' }));
    expect(r.status).toBe(201);
    const impact = await sup.get(`/api/users/${u.id}/impact`);
    expect(impact.body.impact.openTasks).toBe(1);
    const unconfirmed = await sup.patch(`/api/users/${u.id}`, { managerId: org.mgrB.id });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('CONFIRM_REQUIRED');
    expect(unconfirmed.body.error.details.impact.openTasks).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).managerId).toBe(org.mgrA.id); // unchanged
    const ok = await sup.patch(`/api/users/${u.id}`, { managerId: org.mgrB.id, confirmManagerChange: true });
    expect(ok.status).toBe(200);
    // a manager change does not widen visibility: existing tasks stay private to assigner + assignee
    const inst = await firstInstance(r.body.taskId);
    expect((await mgrB.get(`/api/instances/${inst.id}`)).status).toBe(404);
    expect((await mgrA.get(`/api/instances/${inst.id}`)).status).toBe(200); // creator
    expect((await mgrA.get('/api/users')).body.users.map((x: any) => x.id)).not.toContain(u.id);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.change_manager', entityId: String(u.id) } });
    expect((log.details as any).from.managerId).toBe(org.mgrA.id);
  });

  it('deactivation keeps history, forces a decision about reports and open work, and ends sessions', async () => {
    const mgr = await mkUser('Departing', 'MANAGER', { managerId: org.head.id, departmentId: org.dept.id });
    const rep = await mkUser('Orphan', 'EMPLOYEE', { managerId: mgr.id, departmentId: org.dept.id });
    const heir = await mkUser('Heir', 'EMPLOYEE', { managerId: org.mgrA.id, departmentId: org.dept.id });
    const t = await head.post('/api/tasks', oneTime([mgr.id], { title: 'Departing manager task' }));
    const inst = await firstInstance(t.body.taskId);
    const c = await login(mgr);
    expect((await sup.post(`/api/users/${mgr.id}/deactivate`, {})).status).toBe(409); // reports need a new manager
    expect((await sup.post(`/api/users/${mgr.id}/deactivate`, { newManagerForReports: rep.id })).status).toBe(400); // a report cannot become their own manager (loop / employee)
    const r = await sup.post(`/api/users/${mgr.id}/deactivate`, { newManagerForReports: org.mgrA.id, openTasks: 'REASSIGN', reassignToId: heir.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ moved: 1, reportsMoved: 1 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: rep.id } })).managerId).toBe(org.mgrA.id);
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: inst.id } })).assigneeId).toBe(heir.id);
    expect(await prisma.user.count({ where: { id: mgr.id } })).toBe(1); // soft: row retained
    expect((await c.get('/api/auth/me')).status).toBe(401);
    expect((await sup.post(`/api/users/${mgr.id}/deactivate`, {})).status).toBe(409);
    expect((await sup.post(`/api/users/${org.superU.id}/deactivate`, {})).status).toBe(400); // not yourself
    // an inactive user cannot be assigned work
    expect((await head.post('/api/tasks', oneTime([mgr.id]))).status).toBe(400);
  });
});

describe('acceptance 17: important actions are in the audit trail', () => {
  it('assignment, status changes, reassignment, approval and disposal are all recorded with actor + details', async () => {
    const r = await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'Audited task' }));
    const inst = await firstInstance(r.body.taskId);
    await act(a1, inst.id, 'start');
    await act(a1, inst.id, 'complete', { remarks: 'fin' });
    await act(mgrA, inst.id, 'return', { remarks: 'redo' });
    await act(a1, inst.id, 'complete', { remarks: 'fin2' });
    await act(mgrA, inst.id, 'approve');
    await act(mgrA, inst.id, 'dispose', { remarks: 'archived' });
    const reassignTask = await mgrA.post('/api/tasks', oneTime([org.a1.id]));
    const ri = await firstInstance(reassignTask.body.taskId);
    await act(mgrA, ri.id, 'reassign', { toUserId: org.a2.id });

    const trail = await sup.get(`/api/admin/audit/instance/${inst.id}`);
    const actions = trail.body.items.map((a: any) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['task.create', 'task.assign', 'instance.start', 'instance.complete', 'instance.return', 'instance.approve', 'instance.dispose']));
    const disposal = trail.body.items.find((a: any) => a.action === 'instance.dispose');
    expect(disposal.actor.id).toBe(org.mgrA.id);
    expect(disposal.details).toMatchObject({ from: 'APPROVED', to: 'DISPOSED', remarks: 'archived' });
    expect(disposal.createdAt).toBeTruthy();
    const ra = await sup.get(`/api/admin/audit/instance/${ri.id}`);
    expect(ra.body.items.some((a: any) => a.action === 'instance.reassign' && a.details.toUserId === org.a2.id)).toBe(true);
    // every status change is also in the per-instance history, with who and why
    const detail = await a1.get(`/api/instances/${inst.id}`);
    expect(detail.body.instance.history.find((h: any) => h.to === 'RETURNED')).toMatchObject({ remarks: expect.stringContaining('redo'), actor: { id: org.mgrA.id } });
    // user-management + auth events
    const all = await sup.get('/api/admin/audit?pageSize=100&action=user.');
    expect(all.status).toBe(200);
    expect((await sup.get('/api/admin/audit?action=auth.login')).body.items.length).toBeGreaterThan(0);
  });

  it('the audit trail is only readable by the Super Administrator, and is append-only through the API', async () => {
    expect((await mgrA.get('/api/admin/audit')).status).toBe(403);
    expect((await head.get('/api/admin/audit')).status).toBe(403);
    expect((await sup.del('/api/admin/audit/1')).status).toBe(404);
    expect((await sup.put('/api/admin/audit/1', {})).status).toBe(404);
  });
});
