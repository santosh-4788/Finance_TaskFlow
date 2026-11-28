import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { prisma } from '../src/lib/db';
import { login, mkOrg, oneTime, firstInstance, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let mgr: Client, emp: Client, emp2: Client, head: Client, sup: Client, mgrB: Client;

beforeAll(async () => {
  org = await mkOrg();
  [mgr, emp, emp2, head, sup, mgrB] = await Promise.all([login(org.mgrA), login(org.a1), login(org.a2), login(org.head), login(org.superU), login(org.mgrB)]);
});

const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);

describe('acceptance 2-7: one-time task, full lifecycle', () => {
  let instId: number;
  it('manager assigns a one-time task; employee sees it immediately in Assigned to Me (+ notification)', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { title: 'Reconcile register', priority: 'HIGH', requiresApproval: true }));
    expect(r.status).toBe(201);
    expect(r.body.state).toBe('ACTIVE');
    const list = await emp.get('/api/instances?view=assigned-to-me');
    const item = list.body.items.find((i: any) => i.title === 'Reconcile register');
    expect(item).toBeTruthy();
    expect(item.status).toBe('ASSIGNED');
    expect(item.actions).toContain('start');
    instId = item.id;
    const n = await emp.get('/api/notifications');
    expect(n.body.items.some((x: any) => x.type === 'ASSIGNED' && x.instanceId === instId)).toBe(true);
    expect(n.body.unread).toBeGreaterThan(0);
  });

  it('only the assignee can start; the employee starts and then submits with remarks', async () => {
    expect((await act(mgr, instId, 'start')).status).toBe(403);
    const s = await act(emp, instId, 'start');
    expect(s.status).toBe(200);
    expect(s.body.instance.status).toBe('IN_PROGRESS');
    expect((await act(emp, instId, 'complete', {})).status).toBe(400); // remarks mandatory
    const c = await act(emp, instId, 'complete', { remarks: 'All 120 rows reconciled' });
    expect(c.status).toBe(200);
    expect(c.body.instance.status).toBe('PENDING_REVIEW');
    expect(c.body.instance.completionRemarks).toBe('All 120 rows reconciled');
  });

  it('manager is notified, sees it under Pending My Review; the assignee cannot approve their own work', async () => {
    const n = await mgr.get('/api/notifications');
    expect(n.body.items.some((x: any) => x.type === 'SUBMITTED' && x.instanceId === instId)).toBe(true);
    const pr = await mgr.get('/api/instances?view=pending-review');
    expect(pr.body.items.map((i: any) => i.id)).toContain(instId);
    expect((await act(emp, instId, 'approve')).status).toBe(403);
    expect((await emp.get('/api/instances?view=pending-review')).body.items).toHaveLength(0);
  });

  it('reviewer returns it with remarks; assignee reworks and resubmits', async () => {
    expect((await act(mgr, instId, 'return', {})).status).toBe(400); // remarks required
    const r = await act(mgr, instId, 'return', { remarks: 'Totals do not match' });
    expect(r.body.instance.status).toBe('RETURNED');
    expect((await act(emp, instId, 'start')).body.instance.status).toBe('IN_PROGRESS');
    const c = await act(emp, instId, 'complete', { remarks: 'Fixed totals' });
    expect(c.body.instance.status).toBe('PENDING_REVIEW');
  });

  it('manager approves, then disposes; completed and disposed are distinct states', async () => {
    expect((await act(mgr, instId, 'dispose')).status).toBe(409); // cannot dispose before approval
    const a = await act(mgr, instId, 'approve', { remarks: 'OK' });
    expect(a.body.instance.status).toBe('APPROVED');
    expect(a.body.instance.disposedAt).toBeNull();
    const d = await act(mgr, instId, 'dispose', { remarks: 'Filed' });
    expect(d.body.instance.status).toBe('DISPOSED');
    expect(d.body.instance.disposedAt).toBeTruthy();
    expect(await prisma.disposalRecord.count({ where: { instanceId: instId } })).toBe(1);
    expect(await prisma.approvalRecord.count({ where: { instanceId: instId } })).toBe(2); // return + approve
  });

  it('appears in the Disposed archive and is read-only for the assignee', async () => {
    const arch = await emp.get('/api/instances?view=disposed');
    expect(arch.body.items.map((i: any) => i.id)).toContain(instId);
    expect((await emp.get('/api/instances?view=assigned-to-me')).body.items.map((i: any) => i.id)).not.toContain(instId);
    for (const a of ['start', 'complete', 'approve', 'dispose', 'reopen', 'cancel']) {
      const r = await act(emp, instId, a, { remarks: 'try' });
      expect([403, 409]).toContain(r.status);
    }
    expect((await emp.patch(`/api/instances/${instId}`, { title: 'hacked' })).status).toBeGreaterThanOrEqual(400);
    expect((await emp.post(`/api/instances/${instId}/comments`, { body: 'hi' })).status).toBe(409);
    const detail = await emp.get(`/api/instances/${instId}`);
    expect(detail.body.instance.actions).toEqual([]);
    expect(detail.body.instance.disposal.by.id).toBe(org.mgrA.id);
    expect(detail.body.instance.history.map((h: any) => h.to)).toEqual(['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'RETURNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'APPROVED', 'DISPOSED']);
  });

  it('an invalid action or double-dispose is rejected cleanly', async () => {
    expect((await act(mgr, instId, 'dispose')).status).toBe(409);
    expect((await act(mgr, instId, 'explode')).status).toBe(404);
  });
});

describe('acceptance 14: overdue is a calculated indicator, never auto-disposal', () => {
  it('an open task past its due time is flagged overdue but keeps its workflow status', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { title: 'Late one' }));
    const inst = await firstInstance(r.body.taskId);
    await prisma.taskInstance.update({ where: { id: inst.id }, data: { startAt: new Date(Date.now() - 3 * 864e5), dueAt: new Date(Date.now() - 864e5) } });
    const gen = await sup.post('/api/admin/jobs/occurrences');
    expect(gen.status).toBe(200);
    await sup.post('/api/admin/jobs/reminders');
    const d = await emp.get(`/api/instances/${inst.id}`);
    expect(d.body.instance.overdue).toBe(true);
    expect(d.body.instance.phase).toBe('OVERDUE');
    expect(d.body.instance.status).toBe('ASSIGNED');
    expect(d.body.instance.disposedAt).toBeNull();
    const overdueOnly = await emp.get('/api/instances?overdue=true');
    expect(overdueOnly.body.items.map((i: any) => i.id)).toContain(inst.id);
    // a submitted-but-unreviewed task is NOT overdue, and a completed one stays completed
    await act(emp, inst.id, 'complete', { remarks: 'done late' });
    const after = await emp.get(`/api/instances/${inst.id}`);
    expect(after.body.instance.overdue).toBe(false);
    expect(after.body.instance.status).toBe('PENDING_REVIEW');
  });

  it('upcoming vs active phases', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { startDate: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), dueDate: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10) }));
    expect(r.status).toBe(201);
    const inst = await firstInstance(r.body.taskId);
    expect((await emp.get(`/api/instances/${inst.id}`)).body.instance.phase).toBe('UPCOMING');
    const r2 = await mgr.post('/api/tasks', oneTime([org.a1.id]));
    expect((await emp.get(`/api/instances/${(await firstInstance(r2.body.taskId)).id}`)).body.instance.phase).toBe('ACTIVE');
  });
});

describe('approval is optional; direct completion & disposal', () => {
  it('without approval, completion goes straight to COMPLETED and an authorised user disposes it', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { requiresApproval: false }));
    const inst = await firstInstance(r.body.taskId);
    const c = await act(emp, inst.id, 'complete', { remarks: 'done' });
    expect(c.body.instance.status).toBe('COMPLETED');
    expect(c.body.instance.disposedAt).toBeNull();
    expect((await act(emp, inst.id, 'dispose')).status).toBe(403); // assignee cannot close their own task
    const d = await act(mgr, inst.id, 'dispose');
    expect(d.body.instance.status).toBe('DISPOSED');
  });

  it('org setting autoDisposeDirect closes direct completions automatically', async () => {
    await sup.put('/api/settings', { autoDisposeDirect: true });
    try {
      const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { requiresApproval: false }));
      const inst = await firstInstance(r.body.taskId);
      const c = await act(emp, inst.id, 'complete', { remarks: 'done' });
      expect(c.body.instance.status).toBe('DISPOSED');
      expect(await prisma.disposalRecord.count({ where: { instanceId: inst.id } })).toBe(1);
      // approval-required tasks are NOT auto-disposed
      const r2 = await mgr.post('/api/tasks', oneTime([org.a1.id], { requiresApproval: true }));
      const i2 = await firstInstance(r2.body.taskId);
      expect((await act(emp, i2.id, 'complete', { remarks: 'done' })).body.instance.status).toBe('PENDING_REVIEW');
    } finally {
      await sup.put('/api/settings', { autoDisposeDirect: false });
    }
  });

  it('a self-assigned task skips review and the creator can close it', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.mgrA.id], { requiresApproval: true }));
    const inst = await firstInstance(r.body.taskId);
    expect((await act(mgr, inst.id, 'complete', { remarks: 'done' })).body.instance.status).toBe('COMPLETED');
    expect((await act(mgr, inst.id, 'dispose')).body.instance.status).toBe('DISPOSED');
  });
});

describe('reopen, cancel, reassign, evidence, comments', () => {
  it('reviewer can reopen a completed task; reason is required', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { requiresApproval: false }));
    const inst = await firstInstance(r.body.taskId);
    await act(emp, inst.id, 'complete', { remarks: 'done' });
    expect((await act(mgr, inst.id, 'reopen', {})).status).toBe(400);
    const re = await act(mgr, inst.id, 'reopen', { remarks: 'Missed section 3' });
    expect(re.body.instance.status).toBe('REOPENED');
    expect(re.body.instance.completedAt).toBeNull();
    expect((await act(emp, inst.id, 'start')).body.instance.status).toBe('IN_PROGRESS');
  });

  it('cancel needs authority + a reason and notifies the assignee', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id]));
    const inst = await firstInstance(r.body.taskId);
    expect((await act(emp, inst.id, 'cancel', { remarks: 'nah' })).status).toBe(403);
    expect((await act(mgr, inst.id, 'cancel', {})).status).toBe(400);
    expect((await act(mgr, inst.id, 'cancel', { remarks: 'No longer needed' })).body.instance.status).toBe('CANCELLED');
    expect((await emp.get('/api/notifications')).body.items.some((n: any) => n.type === 'CANCELLED' && n.instanceId === inst.id)).toBe(true);
  });

  it('reassign records who/from/to and the new assignee sees it', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id]));
    const inst = await firstInstance(r.body.taskId);
    expect((await act(emp, inst.id, 'reassign', { toUserId: org.a2.id })).status).toBe(403);
    expect((await act(mgr, inst.id, 'reassign', { toUserId: org.b1.id })).status).toBe(403); // outside mgrA's hierarchy
    const ok = await act(mgr, inst.id, 'reassign', { toUserId: org.a2.id, remarks: 'Workload' });
    expect(ok.status).toBe(200);
    expect(ok.body.instance.assignee.id).toBe(org.a2.id);
    expect((await emp2.get('/api/instances?view=assigned-to-me')).body.items.map((i: any) => i.id)).toContain(inst.id);
    expect((await emp.get(`/api/instances/${inst.id}`)).status).toBe(404); // a1 lost access
    const rec = await prisma.reassignment.findFirstOrThrow({ where: { instanceId: inst.id } });
    expect([rec.fromUserId, rec.toUserId, rec.byUserId]).toEqual([org.a1.id, org.a2.id, org.mgrA.id]);
  });

  it('mandatory completion evidence blocks completion until a file is attached; downloads are authorised + safe', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { evidenceRequired: true }));
    const inst = await firstInstance(r.body.taskId);
    expect((await act(emp, inst.id, 'complete', { remarks: 'done' })).status).toBe(400);
    // disallowed type
    const bad = await emp.raw.post(`/api/instances/${inst.id}/evidence`).set('X-Requested-With', 'taskflow').attach('file', Buffer.from('<script>alert(1)</script>'), 'evil.html');
    expect(bad.status).toBe(400);
    // manager cannot attach evidence for the assignee
    const notMine = await mgr.raw.post(`/api/instances/${inst.id}/evidence`).set('X-Requested-With', 'taskflow').attach('file', Buffer.from('x'), 'a.txt');
    expect(notMine.status).toBe(409);
    const up = await emp.raw.post(`/api/instances/${inst.id}/evidence`).set('X-Requested-With', 'taskflow').attach('file', Buffer.from('proof of work'), '../../etc/passwd.txt');
    expect(up.status).toBe(201);
    expect(up.body.attachment.originalName).not.toContain('/');
    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id: up.body.attachment.id } });
    expect(stored.storedName).toMatch(/^[0-9a-f]{48}\.txt$/); // random server-side name
    expect(fs.existsSync(path.resolve('.test-uploads', stored.storedName))).toBe(true);
    expect((await act(emp, inst.id, 'complete', { remarks: 'done' })).status).toBe(200);
    // download: assignee + manager OK, outsiders get 404
    const dl = await mgr.get(`/api/attachments/${stored.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/attachment/);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect((await mgrB.get(`/api/attachments/${stored.id}/download`)).status).toBe(404);
    expect((await emp2.get(`/api/attachments/${stored.id}/download`)).status).toBe(404);
  });

  it('comments, clarification requests and blockers notify the other side', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id]));
    const inst = await firstInstance(r.body.taskId);
    expect((await emp.post(`/api/instances/${inst.id}/comments`, { body: 'Which register?', kind: 'CLARIFICATION' })).status).toBe(201);
    expect((await emp.post(`/api/instances/${inst.id}/comments`, { body: 'Waiting on access', kind: 'BLOCKER' })).status).toBe(201);
    expect((await emp.post(`/api/instances/${inst.id}/comments`, { body: '<img src=x onerror=alert(1)>Hello' })).body.comment.body).toBe('Hello');
    const n = (await mgr.get('/api/notifications')).body.items;
    expect(n.some((x: any) => x.type === 'BLOCKER' && x.instanceId === inst.id)).toBe(true);
    expect((await emp.post(`/api/instances/${inst.id}/comments`, { body: '' })).status).toBe(400);
  });
});

describe('assignment modes and validation', () => {
  it('INDEPENDENT (default): each assignee has their own copy and status', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id, org.a2.id]));
    const rows = await prisma.taskInstance.findMany({ where: { taskId: r.body.taskId } });
    expect(rows).toHaveLength(2);
    const mine = rows.find((x) => x.assigneeId === org.a1.id)!;
    await act(emp, mine.id, 'complete', { remarks: 'done' });
    const other = await prisma.taskInstance.findFirstOrThrow({ where: { taskId: r.body.taskId, assigneeId: org.a2.id } });
    expect(other.status).toBe('ASSIGNED');
    expect(new Set(rows.map((x) => x.id)).size).toBe(2); // unique instance ids
  });

  it('SHARED: completion by one assignee completes it for everyone', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id, org.a2.id], { assignmentMode: 'SHARED' }));
    const mine = await firstInstance(r.body.taskId, org.a1.id);
    await act(emp, mine.id, 'complete', { remarks: 'I did it' });
    const other = await firstInstance(r.body.taskId, org.a2.id);
    expect(other.status).toBe('CANCELLED');
    expect(await prisma.statusHistory.count({ where: { instanceId: other.id, remarks: { contains: 'completed by' } } })).toBe(1);
  });

  it('rejects invalid date/time combinations and missing fields', async () => {
    const bad = (over: object) => mgr.post('/api/tasks', oneTime([org.a1.id], over));
    expect((await bad({ title: '   ' })).status).toBe(400);
    expect((await bad({ dueDate: '2020-01-01' })).status).toBe(400); // due in the past
    expect((await bad({ startDate: '2030-01-02', dueDate: '2030-01-01' })).status).toBe(400); // due before start
    expect((await bad({ startDate: '2030-01-01', dueDate: '2030-01-01', startTime: '10:00', dueTime: '09:00' })).status).toBe(400);
    expect((await bad({ dueDate: '2030-02-31' })).status).toBe(400);
    expect((await bad({ dueTime: '25:00' })).status).toBe(400);
    expect((await mgr.post('/api/tasks', oneTime([], {}))).status).toBe(400); // no assignee
    expect((await bad({ assigneeIds: [999999] })).status).toBe(400);
    expect((await bad({ priority: 'URGENT' })).status).toBe(400);
  });

  it('strips script from rich-text fields', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { description: '<p onclick="x()">Hi <script>alert(1)</script><b>there</b></p><a href="javascript:alert(1)">x</a>' }));
    const inst = await firstInstance(r.body.taskId);
    expect(inst.description).not.toMatch(/script|onclick|javascript:/i);
    expect(inst.description).toContain('<b>there</b>');
  });
});

describe('drafts', () => {
  it('a draft is invisible to the assignee until assigned, then appears with a notification', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { title: 'Draft job', saveAs: 'draft' }));
    expect(r.body.state).toBe('DRAFT');
    expect(await prisma.taskInstance.count({ where: { taskId: r.body.taskId } })).toBe(0);
    expect((await emp.get('/api/instances?q=Draft job')).body.items).toHaveLength(0);
    expect((await mgr.get('/api/tasks/drafts')).body.drafts.map((d: any) => d.id)).toContain(r.body.taskId);
    expect((await emp.get(`/api/tasks/${r.body.taskId}`)).status).toBe(404); // drafts are private to the creator
    const upd = await mgr.put(`/api/tasks/${r.body.taskId}`, oneTime([org.a1.id, org.a2.id], { title: 'Draft job v2', saveAs: 'draft' }));
    expect(upd.status).toBe(200);
    expect((await mgr.post(`/api/tasks/${r.body.taskId}/assign`)).status).toBe(200);
    expect((await emp.get('/api/instances?q=Draft job v2')).body.items).toHaveLength(1);
    expect((await mgr.post(`/api/tasks/${r.body.taskId}/assign`)).status).toBe(409); // cannot assign twice
    expect((await mgr.del(`/api/tasks/${r.body.taskId}`)).status).toBe(200); // the creator may delete it (soft delete)
    expect((await emp.get('/api/instances?q=Draft job v2')).body.items).toHaveLength(0);
    expect((await prisma.task.findFirstOrThrow({ where: { id: r.body.taskId, isActive: false } })).deletedById).toBe(org.mgrA.id);
  });

  it('only the owner can edit/delete a draft', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id], { saveAs: 'draft' }));
    expect((await mgrB.put(`/api/tasks/${r.body.taskId}`, oneTime([org.b1.id], { saveAs: 'draft' }))).status).toBe(404);
    expect((await mgrB.del(`/api/tasks/${r.body.taskId}`)).status).toBe(404);
    expect((await mgr.del(`/api/tasks/${r.body.taskId}`)).status).toBe(200);
  });
});

describe('concurrency', () => {
  it('two simultaneous approvals: exactly one wins, history has no duplicate', async () => {
    const r = await mgr.post('/api/tasks', oneTime([org.a1.id]));
    const inst = await firstInstance(r.body.taskId);
    await act(emp, inst.id, 'complete', { remarks: 'done' });
    const [x, y] = await Promise.all([act(mgr, inst.id, 'approve'), act(mgr, inst.id, 'approve')]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(await prisma.statusHistory.count({ where: { instanceId: inst.id, toStatus: 'APPROVED' } })).toBe(1);
    expect(await prisma.approvalRecord.count({ where: { instanceId: inst.id } })).toBe(1);
  });
});
