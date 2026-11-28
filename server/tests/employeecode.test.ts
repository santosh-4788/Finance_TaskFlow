import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { app, login, mkOrg, oneTime, uniq, type Client , PASSWORD } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client;
const code = () => `9${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const signIn = (name: string, password: string) => request.agent(app).post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: name, password });

beforeAll(async () => {
  org = await mkOrg();
  sup = await login(org.superU);
});

describe('employee-code usernames', () => {
  it('a new user signs in with their employee code and must change the default password first', async () => {
    const c = code();
    const r = await sup.post('/api/users', { name: 'Code User', email: `code.${uniq()}@test.local`, role: 'EMPLOYEE', employeeCode: c, designation: 'Center Manager', password: 'Pass@123', managerId: org.mgrA.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.user).toMatchObject({ employeeCode: c, designation: 'Center Manager', mustChangePassword: true });

    const agent = request.agent(app);
    const ok = await agent.post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: c, password: 'Pass@123' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.user).toMatchObject({ employeeCode: c, mustChangePassword: true });
    // forced change, then the new password works and the flag is cleared
    const ch = await agent.post('/api/auth/change-password').set('X-Requested-With', 'taskflow').send({ currentPassword: 'Pass@123', newPassword: 'NewPass@456' });
    expect(ch.status, JSON.stringify(ch.body)).toBeLessThan(300);
    expect((await signIn(c, 'Pass@123')).status).toBe(401);
    const again = await signIn(c, 'NewPass@456');
    expect(again.status).toBe(200);
    expect(again.body.user.mustChangePassword).toBe(false);
  });

  it('e-mail sign-in still works; wrong codes are rejected; codes are unique', async () => {
    expect((await signIn(org.a1.email, PASSWORD)).status).toBe(200);
    expect((await signIn('000000000', 'Pass@123')).status).toBe(401);
    expect((await signIn('', 'x')).status).toBe(400);
    const c = code();
    await prisma.user.update({ where: { id: org.a2.id }, data: { employeeCode: c } });
    const dup = await sup.post('/api/users', { name: 'Dup', email: `dup.${uniq()}@test.local`, role: 'EMPLOYEE', employeeCode: c, password: 'Pass@123' });
    expect(dup.status).toBe(409);
  });

  it('assigning a task notifies the assignee (looked up by employee code)', async () => {
    const c = code();
    const u = (await sup.post('/api/users', { name: 'Notify Me', email: `n.${uniq()}@test.local`, role: 'EMPLOYEE', employeeCode: c, password: 'Pass@123', managerId: org.mgrA.id, mustChangePassword: false })).body.user;
    const mgr = await login(org.mgrA);
    const t = await mgr.post('/api/tasks', oneTime([u.id], { title: 'Hello from your manager' }));
    expect(t.status).toBe(201);
    const agent = request.agent(app);
    await agent.post('/api/auth/login').set('X-Requested-With', 'taskflow').send({ email: c, password: 'Pass@123' });
    const n = (await agent.get('/api/notifications')).body;
    expect(n.unread).toBeGreaterThan(0);
    expect(n.items[0]).toMatchObject({ type: 'ASSIGNED', title: 'New task: Hello from your manager' });
  });
});
