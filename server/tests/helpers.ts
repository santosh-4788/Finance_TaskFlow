import { randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import { DateTime } from 'luxon';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/db';
import { orgTz } from '../src/lib/time';

export const app = createApp();
// Random per run: the test accounts live briefly in the real database, so nobody else can sign in with them.
export const PASSWORD = `T3st-${randomBytes(12).toString('base64url')}!`;
let seq = 0;
export const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

const hash = bcrypt.hashSync(PASSWORD, 4); // cheap cost: tests only

export async function mkUser(name: string, role: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE', opts: { managerId?: number; departmentId?: number; canAssign?: boolean; canAssignCrossDept?: boolean } = {}) {
  return prisma.user.create({ data: { name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@test.local`, passwordHash: hash, role, ...opts } });
}

/** A small org: super, head(admin) -> mgrA -> (a1,a2) ; head -> mgrB -> (b1). Unique per call so tests never collide. */
export async function mkOrg() {
  const dept = await prisma.department.create({ data: { name: `Dept ${uniq()}` } });
  const dept2 = await prisma.department.create({ data: { name: `Dept ${uniq()}` } });
  const superU = await mkUser('Super', 'SUPER_ADMIN');
  const head = await mkUser('Head', 'ADMIN', { departmentId: dept.id });
  const mgrA = await mkUser('MgrA', 'MANAGER', { managerId: head.id, departmentId: dept.id });
  const mgrB = await mkUser('MgrB', 'MANAGER', { managerId: head.id, departmentId: dept2.id });
  const a1 = await mkUser('EmpA1', 'EMPLOYEE', { managerId: mgrA.id, departmentId: dept.id });
  const a2 = await mkUser('EmpA2', 'EMPLOYEE', { managerId: mgrA.id, departmentId: dept.id });
  const b1 = await mkUser('EmpB1', 'EMPLOYEE', { managerId: mgrB.id, departmentId: dept2.id });
  return { dept, dept2, superU, head, mgrA, mgrB, a1, a2, b1 };
}

export interface Client {
  user: { id: number; email: string };
  get: (url: string) => request.Test;
  post: (url: string, body?: object) => request.Test;
  put: (url: string, body?: object) => request.Test;
  patch: (url: string, body?: object) => request.Test;
  del: (url: string) => request.Test;
  raw: ReturnType<typeof request.agent>;
}

export async function login(u: { id: number; email: string }): Promise<Client> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: u.email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${u.email}: ${res.status} ${JSON.stringify(res.body)}`);
  const h = (t: request.Test) => t.set('X-Requested-With', 'taskflow');
  return {
    user: u,
    get: (url) => agent.get(url),
    post: (url, body = {}) => h(agent.post(url)).send(body),
    put: (url, body = {}) => h(agent.put(url)).send(body),
    patch: (url, body = {}) => h(agent.patch(url)).send(body),
    del: (url) => h(agent.delete(url)),
    raw: agent,
  };
}

const now = () => DateTime.now().setZone(orgTz());
export const dayOffset = (n: number) => now().plus({ days: n }).toFormat('yyyy-LL-dd');
export const today = () => dayOffset(0);

/** A valid one-time task payload: starts earlier today, due `dueInDays` days from now at 18:00 (always future when dueInDays >= 1). */
export function oneTime(assigneeIds: number[], over: object = {}) {
  return { title: `Task ${uniq()}`, assigneeIds, type: 'ONE_TIME', startDate: dayOffset(0), startTime: '00:00', dueDate: dayOffset(2), dueTime: '18:00', saveAs: 'assign', ...over };
}

export const daily = (assigneeIds: number[], startOffset: number, endOffset: number | null, over: object = {}, rec: object = {}) => ({
  title: `Daily ${uniq()}`, assigneeIds, type: 'RECURRING', saveAs: 'assign',
  recurrence: { frequency: 'DAILY', interval: 1, startDate: dayOffset(startOffset), endDate: endOffset === null ? null : dayOffset(endOffset), startTime: '09:00', endTime: '10:00', ...rec },
  ...over,
});

export async function firstInstance(taskId: number, assigneeId?: number) {
  return prisma.taskInstance.findFirstOrThrow({ where: { taskId, ...(assigneeId ? { assigneeId } : {}) }, orderBy: { scheduledDate: 'asc' } });
}
