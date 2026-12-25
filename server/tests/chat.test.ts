/**
 * Chat: who can see what, messages, groups, files, live pushes, scheduled messages and calls (against a stand-in for LiveKit).
 * ONLY for an isolated database: the workers under test handle every open call and due message they find, so on the live
 * database they would end real calls. Runs only with CHAT_TESTS=isolated (and CHAT_ENABLED=true); otherwise skipped.
 */
import crypto, { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import fs from 'fs';
import http from 'http';
import JSZip from 'jszip';
import os from 'os';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createSession } from '../src/auth/session';
import { config } from '../src/lib/config';
import { Prisma, prisma } from '../src/lib/db';
import { setChatAccess } from '../src/services/chatAccess';
import { startChat } from '../src/services/chat';
import { callWorker } from '../src/services/chat/calls';
import { checkContent } from '../src/services/chat/files';
import { scheduledWorker } from '../src/services/chat/scheduled';
import { app, login, mkUser, type Client } from './helpers';

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);
let a: Client, b: Client, c: Client, d: Client;
let server: http.Server, stop: () => void, fake: http.Server;
let inRoom: string[] = [];
const roomCalls: string[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error('timed out'); await wait(50); } }

const cookieOf = async (u: Client) => `tf_session=${(await createSession(u.user.id, {})).token}`;
type Sock = { ws: WebSocket; events: { event: string; data: any }[]; got: (e: string, f?: (d: any) => boolean) => Promise<any> };
async function socket(u: Client, origin = config.webOrigins[0], cookie?: string): Promise<Sock> {
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/ws`, { headers: { cookie: cookie ?? (await cookieOf(u)), origin } });
  const events: Sock['events'] = [];
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await new Promise<void>((ok, no) => { ws.on('error', no); ws.once('message', () => ok()); });
  return { ws, events, got: async (e, f = () => true) => (await until(() => events.find((x) => x.event === e && f(x.data)))).data };
}
const direct = async (x: Client, y: Client) => (await x.post('/api/chat/direct', { userId: String(y.user.id) })).body.id as string;
const say = async (x: Client, conv: string, body: string, extra = {}) => (await x.post(`/api/chat/conversations/${conv}/messages`, { body, clientMessageId: randomUUID(), ...extra })).body;

const allow = (id: number) => setChatAccess(prisma, id, true, id);
const isolated = process.env.CHAT_TESTS === 'isolated';
let hidden: Awaited<ReturnType<typeof mkUser>>;

beforeAll(async () => {
  if (!isolated) return;
  hidden = await mkUser('Hidden Person', 'SUPER_ADMIN');
  config.hiddenAccounts = [hidden.email]; // before the first request: the list is cached
  const users = await Promise.all(['Chat A', 'Chat B', 'Chat C', 'Chat D'].map((n) => mkUser(n, 'EMPLOYEE')));
  for (const u of users) await allow(u.id);
  [a, b, c, d] = (await Promise.all(users.map(login))) as [Client, Client, Client, Client];
  fake = http.createServer((req, res) => {
    roomCalls.push(req.url!.split('/').pop()!);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url!.endsWith('ListParticipants') ? { participants: inRoom.map((identity) => ({ identity })) } : {}));
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  Object.assign(config, { LIVEKIT_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, LIVEKIT_PUBLIC_URL: 'wss://calls.test', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret-for-tests-secret-for-tests' });
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stop = startChat(server);
});
afterAll(async () => { stop?.(); server?.close(); fake?.close(); });

describe.skipIf(!isolated)('direct chats', () => {
  it('has one chat per pair, listed only once a message exists', async () => {
    const [x, y] = await Promise.all([direct(a, b), direct(b, a)]);
    expect(x).toBe(y);
    expect((await a.get('/api/chat/conversations')).body.some((v: any) => v.id === x)).toBe(false);
    await say(a, x, 'hello');
    const [mine] = (await b.get('/api/chat/conversations')).body;
    expect(mine).toMatchObject({ id: x, name: 'Chat A', unread: 1, lastMessage: { preview: 'hello' } });
  });
  it('is invisible to everyone else', async () => {
    const id = await direct(a, b);
    const m = await say(a, id, 'private words');
    const tries = [c.get(`/api/chat/conversations/${id}`), c.get(`/api/chat/conversations/${id}/messages`), c.post(`/api/chat/conversations/${id}/messages`, { body: 'x' }), c.put(`/api/chat/messages/${m.id}`, { body: 'x' }), c.del(`/api/chat/messages/${m.id}`),
      c.post(`/api/chat/messages/${m.id}/reactions`, { emoji: '👍' }), c.post(`/api/chat/messages/${m.id}/save`), c.post(`/api/chat/messages/${m.id}/pin`), c.get(`/api/chat/conversations/${id}/pins`), c.post(`/api/chat/messages/${m.id}/forward`, { conversationIds: [id] }), c.post('/api/chat/calls', { conversationId: id })];
    for (const r of await Promise.all(tries)) expect(r.status).toBe(404);
    expect((await c.get('/api/chat/search?q=private')).body.items).toEqual([]);
    expect((await c.get('/api/chat/conversations/not-an-id')).status).toBe(404);
  });
  it('saves a retried message once', async () => {
    const id = await direct(a, b), clientMessageId = randomUUID();
    const rs = await Promise.all([1, 2, 3].map(() => a.post(`/api/chat/conversations/${id}/messages`, { body: 'once', clientMessageId })));
    expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
  });
  it('edits, reacts and deletes with the right limits', async () => {
    const id = await direct(a, b), m = await say(a, id, 'draft');
    expect((await b.put(`/api/chat/messages/${m.id}`, { body: 'hack' })).status).toBe(403);
    expect((await a.put(`/api/chat/messages/${m.id}`, { body: 'final' })).body).toMatchObject({ body: 'final' });
    expect((await b.post(`/api/chat/messages/${m.id}/reactions`, { emoji: '👍' })).body.reactions).toMatchObject([{ emoji: '👍', userIds: [String(b.user.id)] }]);
    expect((await b.post(`/api/chat/messages/${m.id}/reactions`, { emoji: '🎉' })).body.reactions).toHaveLength(2);
    expect((await b.post(`/api/chat/messages/${m.id}/reactions`, { emoji: '<b>' })).status).toBe(400);
    const old = await say(a, id, 'old one');
    await prisma.$executeRaw(Prisma.sql`UPDATE TRN_ChatMessage SET createdAt = DATEADD(MINUTE, -61, SYSUTCDATETIME()) WHERE id = ${old.seq}`);
    expect((await a.put(`/api/chat/messages/${old.id}`, { body: 'x' })).status).toBe(409);
    expect((await a.del(`/api/chat/messages/${old.id}`)).status).toBe(409);
    const reply = await say(b, id, 'answer', { replyToId: m.id });
    expect(reply.replyTo).toMatchObject({ preview: 'final' });
    expect((await a.del(`/api/chat/messages/${m.id}`)).status).toBe(204);
    const items = (await b.get(`/api/chat/conversations/${id}/messages`)).body.items;
    expect(items.find((x: any) => x.id === m.id)).toMatchObject({ deleted: true, body: null });
    expect(items.find((x: any) => x.id === reply.id).replyTo).toMatchObject({ deleted: true, preview: null });
  });
  it('pages back, forward and around a message', async () => {
    const id = await direct(c, d), seqs: number[] = [];
    for (let i = 0; i < 12; i++) seqs.push((await say(c, id, `n${i}`)).seq);
    const get = async (q: string) => (await d.get(`/api/chat/conversations/${id}/messages?${q}`)).body;
    expect(await get('limit=5')).toMatchObject({ hasOlder: true, hasNewer: false });
    expect((await get(`limit=5&before=${seqs[7]}`)).items.map((x: any) => x.seq)).toEqual(seqs.slice(2, 7));
    expect((await get(`limit=5&after=${seqs[9]}`)).items.map((x: any) => x.seq)).toEqual(seqs.slice(10));
    const mid = await get(`limit=6&around=${seqs[5]}`);
    expect(mid.items.map((x: any) => x.seq)).toEqual(seqs.slice(3, 9));
    expect(mid).toMatchObject({ hasOlder: true, hasNewer: true });
  });
});

describe.skipIf(!isolated)('groups', () => {
  it('keeps history, roles and the last admin right', async () => {
    const g = (await a.post('/api/chat/groups', { name: 'Team', memberIds: [String(b.user.id)] })).body;
    const early = await say(a, g.id, 'before C joined');
    expect((await b.post(`/api/chat/conversations/${g.id}/members`, { userIds: [String(c.user.id)] })).status).toBe(403);
    expect((await a.post(`/api/chat/conversations/${g.id}/members`, { userIds: [String(c.user.id)] })).status).toBe(204);
    const later = await say(b, g.id, 'quoting', { replyToId: early.id });
    const seen = (await c.get(`/api/chat/conversations/${g.id}/messages`)).body.items;
    expect(seen.some((x: any) => x.id === early.id)).toBe(false);
    expect(seen.find((x: any) => x.id === later.id).replyTo).toBeNull();
    expect((await c.post(`/api/chat/messages/${early.id}/reactions`, { emoji: '👍' })).status).toBe(404);
    expect((await a.del(`/api/chat/conversations/${g.id}/members/${a.user.id}`)).status).toBe(409);
    expect((await b.post(`/api/chat/conversations/${g.id}/messages`, { body: '@all hi', mentionAll: true })).status).toBe(403);
    expect((await a.put(`/api/chat/conversations/${g.id}/members/${b.user.id}/role`, { role: 'ADMIN' })).status).toBe(204);
    expect((await a.del(`/api/chat/conversations/${g.id}/members/${a.user.id}`)).status).toBe(204);
    expect((await a.get(`/api/chat/conversations/${g.id}/messages`)).status).toBe(404);
  });
  it('puts mentions in the bell with a link to the message, and never e-mails them', async () => {
    const g = (await a.post('/api/chat/groups', { name: 'Mentions', memberIds: [String(b.user.id), String(c.user.id)] })).body;
    const m = await say(a, g.id, 'hi @Chat B', { mentionIds: [String(b.user.id), String(d.user.id)] });
    expect(m.mentions).toEqual([{ id: String(b.user.id), name: 'Chat B' }]);
    const n = (await b.get('/api/notifications')).body.items.find((x: any) => x.title.includes('mentioned'));
    expect(n.link).toBe(`/chat?c=${g.id}&seq=${m.seq}`);
    expect(await prisma.notification.count({ where: { userId: b.user.id, emailedAt: null } })).toBe(0);
    expect((await b.get('/api/chat/mentions')).body.items[0]).toMatchObject({ id: m.id, conversationTitle: 'Mentions', mentionsMe: true });
    expect((await c.get('/api/chat/mentions')).body.items).toEqual([]);
  });
  it('saves, pins and schedules', async () => {
    const g = (await a.post('/api/chat/groups', { name: 'Tools', memberIds: [String(b.user.id), String(c.user.id)] })).body;
    const m = await say(a, g.id, 'keep this');
    expect((await b.post(`/api/chat/messages/${m.id}/save`)).body.saved).toBe(true);
    expect((await b.get('/api/chat/saved')).body.items[0].message.id).toBe(m.id);
    expect((await b.post(`/api/chat/messages/${m.id}/pin`)).body.pinned).toBe(true);
    expect((await c.del(`/api/chat/messages/${m.id}/pin`)).status).toBe(403);
    expect((await c.get(`/api/chat/conversations/${g.id}/pins`)).body).toHaveLength(1);
    const post = (body: object) => b.post(`/api/chat/conversations/${g.id}/scheduled`, body);
    expect((await post({ body: 'x', sendAtUtc: new Date().toISOString() })).status).toBe(400);
    const x = (await post({ body: 'first', sendAtUtc: new Date(Date.now() + 3600_000).toISOString() })).body;
    expect((await b.patch(`/api/chat/scheduled/${x.id}`, { body: 'second' })).body).toMatchObject({ body: 'second', sendAtUtc: x.sendAtUtc });
    expect((await b.del(`/api/chat/scheduled/${x.id}`)).body.state).toBe('CANCELLED');
    expect((await b.post(`/api/chat/conversations/${g.id}/mute`, { minutes: 60 })).body.muted).toBe(true);
    expect((await b.post(`/api/chat/conversations/${g.id}/mute`, { minutes: 0 })).body.muted).toBe(false);
    const s = (await post({ body: 'later', sendAtUtc: new Date(Date.now() + 3600_000).toISOString() })).body;
    expect((await a.del(`/api/chat/scheduled/${s.id}`)).status).toBe(404);
    await prisma.$executeRaw(Prisma.sql`UPDATE TRN_ChatScheduled SET sendAt = SYSUTCDATETIME() WHERE publicId = ${s.id}`);
    await Promise.all([scheduledWorker(), scheduledWorker()]);
    await until(async () => (await b.get('/api/chat/scheduled?state=all')).body.items[0].state === 'SENT');
    expect((await a.get(`/api/chat/conversations/${g.id}/messages`)).body.items.filter((x: any) => x.body === 'later')).toHaveLength(1);
  });
});

describe.skipIf(!isolated)('files', () => {
  it('refuses Office files with macros, damaged archives and programs named as text', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('S').addRow(['ok']);
    const clean = Buffer.from(await wb.xlsx.writeBuffer());
    const zip = await JSZip.loadAsync(clean);
    zip.file('xl/vbaProject.bin', 'macro');
    const macro = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const f = `${os.tmpdir()}/onetask-check-${randomUUID()}`;
    const check = async (buf: Buffer, ext: string) => { fs.writeFileSync(f, buf); try { await checkContent(f, ext); return 'ok'; } catch (e) { return (e as Error).message; } finally { fs.rmSync(f); } };
    expect(await check(clean, 'xlsx')).toBe('ok');
    expect(await check(clean, 'zip')).toBe('ok');
    expect(await check(macro, 'xlsx')).toMatch(/macros/);
    expect(await check(clean.subarray(0, clean.length / 2), 'xlsx')).toMatch(/damaged/);
    expect(await check(Buffer.from('MZ program'), 'txt')).toMatch(/not a valid/);
    expect(await check(Buffer.from('plain'), 'txt')).toBe('ok');
  });

  it('checks content, scans, and serves members only', async () => {
    const id = await direct(a, b);
    const send = (buf: Buffer, name: string) => a.raw.post(`/api/chat/conversations/${id}/files`).set('X-Requested-With', 'taskflow').attach('file', buf, name);
    expect((await send(Buffer.from('MZ not a picture'), 'x.png')).status).toBe(400);
    expect((await send(png, 'x.exe')).status).toBe(400);
    const m = (await send(png, 'Scan (1) é.png')).body;
    expect(m.file).toMatchObject({ name: 'Scan (1) é.png', category: 'IMAGE' });
    await until(async () => (await a.get(`/api/chat/files/${m.file.id}`)).status === 200, 40_000);
    const f = await b.get(`/api/chat/files/${m.file.id}`);
    expect(f.headers['content-disposition']).toMatch(/^attachment;/);
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect((await c.get(`/api/chat/files/${m.file.id}`)).status).toBe(404);
    expect((await c.raw.post(`/api/chat/conversations/${id}/files`).set('X-Requested-With', 'taskflow').attach('file', png, 'x.png')).status).toBe(404);
    const other = await direct(a, d);
    const fwd = (await a.post(`/api/chat/messages/${m.id}/forward`, { conversationIds: [other] })).body[0];
    await a.del(`/api/chat/messages/${m.id}`);
    expect((await b.get(`/api/chat/files/${m.file.id}`)).status).toBe(404);
    expect((await d.get(`/api/chat/files/${fwd.file.id}`)).status).toBe(200);
  });
});

describe.skipIf(!isolated)('live channel', () => {
  it('refuses other origins and missing sessions', async () => {
    await expect(socket(a, 'https://evil.example')).rejects.toThrow('403');
    await expect(socket(a, config.webOrigins[0], 'tf_session=nope')).rejects.toThrow('401');
  });
  it('pushes messages, typing and receipts to members only', async () => {
    const id = await direct(a, b);
    const [sa, sb, sc] = await Promise.all([socket(a), socket(b), socket(c)]);
    const m = await say(a, id, 'live');
    await sb.got('message.new', (x) => x.id === m.id);
    sb.ws.send(JSON.stringify({ method: 'Typing', args: [id] }));
    expect(await sa.got('typing')).toMatchObject({ userId: String(b.user.id), conversationId: id });
    sb.ws.send(JSON.stringify({ method: 'Delivered', args: [id, m.seq] }));
    await sa.got('receipt', (x) => x.deliveredSeq === m.seq);
    await b.post(`/api/chat/conversations/${id}/read`, { seq: m.seq });
    await sa.got('receipt', (x) => x.readSeq === m.seq);
    sc.ws.send(JSON.stringify({ method: 'Typing', args: [id] }));
    await wait(300);
    expect(sc.events.some((e) => e.event.startsWith('message'))).toBe(false);
    expect(sa.events.some((e) => e.event === 'typing' && e.data.userId === String(c.user.id))).toBe(false);
    for (const s of [sa, sb, sc]) s.ws.close();
  });
});

describe.skipIf(!isolated)('calls', () => {
  it('rings, connects, blocks strangers and leaves a line in the chat', async () => {
    const id = await direct(a, b), sb = await socket(b);
    const { call, connection } = (await a.post('/api/chat/calls', { conversationId: id, video: true })).body;
    expect(call).toMatchObject({ status: 'RINGING', media: 'VIDEO' });
    const [h, p, sig] = connection.token.split('.');
    expect(sig).toBe(crypto.createHmac('sha256', config.LIVEKIT_API_SECRET).update(`${h}.${p}`).digest('base64url'));
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({ iss: 'key', sub: `call-u-${a.user.id}`, video: { roomJoin: true } });
    expect((await sb.got('call.incoming')).id).toBe(call.id);
    for (const act of ['accept', 'token', 'end', 'leave', 'decline']) expect((await c.post(`/api/chat/calls/${call.id}/${act}`)).status).toBe(404);
    expect((await b.post(`/api/chat/calls/${call.id}/accept`)).body.connection.token).toBeTruthy();
    const other = await direct(c, b);
    expect((await c.post('/api/chat/calls', { conversationId: other })).body.call).toMatchObject({ status: 'MISSED', endReason: 'BUSY' });
    expect((await b.post(`/api/chat/calls/${call.id}/leave`)).status).toBe(204);
    expect((await sb.got('call.ended', (x) => x.id === call.id)).status).toBe('ENDED');
    expect((await a.get(`/api/chat/conversations/${id}/messages`)).body.items.at(-1)).toMatchObject({ kind: 'SYSTEM', body: expect.stringContaining('Video call') });
    expect(roomCalls).toContain('DeleteRoom');
    sb.ws.close();
  });
  it('says ringing only once the call is on their screen', async () => {
    const id = await direct(a, d);
    const state = (x: any) => x.participants.find((p: any) => p.id === String(d.user.id)).ringing;
    const sa = await socket(a);
    const { call } = (await a.post('/api/chat/calls', { conversationId: id })).body;
    expect(state(call)).toBe(false); // d is not signed in anywhere
    sa.ws.send(JSON.stringify({ method: 'Ringing', args: [call.id] })); // the caller cannot say it for them
    await wait(300);
    expect(state((await a.get('/api/chat/calls/current')).body.calls[0])).toBe(false);
    const sd = await socket(d);
    sd.ws.send(JSON.stringify({ method: 'Ringing', args: [call.id] }));
    await sa.got('call.updated', (x) => x.id === call.id && state(x) === true);
    await a.post(`/api/chat/calls/${call.id}/leave`);
    expect(state(await sa.got('call.ended', (x) => x.id === call.id))).toBe(false);
    sa.ws.close(); sd.ws.close();
  });
  it('turns an unanswered call into a missed one, and drops people who vanish', async () => {
    const id = await direct(c, d);
    const { call } = (await c.post('/api/chat/calls', { conversationId: id })).body;
    inRoom = [`call-u-${c.user.id}`];
    await prisma.$executeRaw(Prisma.sql`UPDATE p SET invitedAt = DATEADD(SECOND, -50, SYSUTCDATETIME()) FROM TRN_ChatCallParticipant p JOIN TRN_ChatCall c ON c.id = p.callId WHERE c.publicId = ${call.id}`);
    await callWorker();
    expect((await d.get('/api/chat/calls')).body.items[0]).toMatchObject({ id: call.id, status: 'MISSED', endReason: 'NO_ANSWER' });
    expect((await d.get('/api/notifications')).body.items.some((n: any) => n.title.startsWith('Missed call'))).toBe(true);
    const second = (await c.post('/api/chat/calls', { conversationId: id })).body.call;
    await d.post(`/api/chat/calls/${second.id}/accept`);
    await callWorker();
    inRoom = [];
    await prisma.$executeRaw(Prisma.sql`UPDATE p SET lastConnectedAt = DATEADD(SECOND, -30, p.lastConnectedAt), answeredAt = DATEADD(SECOND, -70, p.answeredAt) FROM TRN_ChatCallParticipant p JOIN TRN_ChatCall c ON c.id = p.callId WHERE c.publicId = ${second.id}`);
    await callWorker();
    expect((await c.get('/api/chat/calls/current')).body.calls).toEqual([]);
  });
  it('is declined, and group calls end for all only by the starter', async () => {
    const id = await direct(a, b);
    const one = (await a.post('/api/chat/calls', { conversationId: id })).body.call;
    await b.post(`/api/chat/calls/${one.id}/decline`);
    expect((await a.get('/api/chat/calls')).body.items[0]).toMatchObject({ id: one.id, status: 'DECLINED' });
    const g = (await a.post('/api/chat/groups', { name: 'Call', memberIds: [String(b.user.id), String(c.user.id)] })).body;
    const two = (await a.post('/api/chat/calls', { conversationId: g.id })).body.call;
    await b.post(`/api/chat/calls/${two.id}/accept`);
    expect((await b.post(`/api/chat/calls/${two.id}/end`)).status).toBe(403);
    expect((await a.post(`/api/chat/calls/${two.id}/invite`, { userIds: [String(d.user.id)] })).body.participants).toHaveLength(4);
    expect((await a.post(`/api/chat/calls/${two.id}/end`)).status).toBe(204);
    expect((await b.get('/api/chat/calls/current')).body.calls).toEqual([]);
  });
});

describe.skipIf(!isolated)('chat access', () => {
  it('is off until a super administrator gives it, and can be taken away', async () => {
    const [boss, e] = await Promise.all([mkUser('Boss Access', 'SUPER_ADMIN').then(login), mkUser('Newbie Access', 'EMPLOYEE').then(login)]);
    const listed = async () => (await boss.get('/api/users')).body.users.find((u: any) => u.id === e.user.id).canChat;
    expect((await e.get('/api/chat/status')).body).toEqual({ enabled: false, reason: 'NO_ACCESS' });
    expect((await e.get('/api/chat/conversations')).status).toBe(403);
    expect((await a.get('/api/chat/people?search=Newbie')).body).toEqual([]);
    expect((await a.post('/api/chat/direct', { userId: String(e.user.id) })).status).toBe(404);
    await expect(socket(e)).rejects.toThrow('401');
    expect(await listed()).toBe(false);
    // Nobody can give it to themselves.
    expect((await e.patch(`/api/users/${e.user.id}`, { canChat: true })).status).toBe(403);
    expect((await a.get('/api/users')).body.users[0].canChat).toBeUndefined();

    expect((await boss.patch(`/api/users/${e.user.id}`, { canChat: true })).status).toBe(200);
    expect((await boss.patch(`/api/users/${e.user.id}`, { canChat: true })).status).toBe(200); // twice is fine
    expect(await listed()).toBe(true);
    expect((await e.get('/api/chat/status')).body.enabled).toBe(true);
    expect((await a.get('/api/chat/people?search=Newbie')).body).toHaveLength(1);
    const conv = await direct(a, e);
    await say(a, conv, 'welcome');
    const s = await socket(e);
    const closed = new Promise<number>((r) => s.ws.once('close', r));

    // Other edits leave it alone.
    await boss.patch(`/api/users/${e.user.id}`, { designation: 'Clerk' });
    expect(await listed()).toBe(true);

    await boss.patch(`/api/users/${e.user.id}`, { canChat: false });
    expect(await closed).toBe(4401);
    expect((await e.get('/api/chat/conversations')).status).toBe(403);
    const refused = await a.post(`/api/chat/conversations/${conv}/messages`, { body: 'still there?', clientMessageId: randomUUID() });
    expect(refused.status).toBe(409);
    expect((await a.post('/api/chat/calls', { conversationId: conv })).status).toBe(409);
  });
});

describe.skipIf(!isolated)('confidential accounts', () => {
  it('cannot be found or added, and show their name only to people they write to', async () => {
    const h = await login(hidden);
    expect((await h.get('/api/chat/status')).body.enabled).toBe(false);
    await allow(hidden.id);
    expect((await h.get('/api/chat/status')).body.enabled).toBe(true);
    expect((await a.get('/api/chat/people?search=Hidden')).body).toEqual([]);
    expect((await a.post('/api/chat/direct', { userId: String(hidden.id) })).status).toBe(404);
    expect((await a.post('/api/chat/groups', { name: 'Finders', memberIds: [String(hidden.id)] })).status).toBe(404);
    const conv = await direct(h, a);
    await say(h, conv, 'hello from me');
    const item = (await a.get('/api/chat/conversations')).body.find((v: any) => v.id === conv);
    expect(item.name).toBe('Hidden Person');
    expect((await say(a, conv, 'hi back')).body).toBe('hi back');
    expect((await b.get('/api/chat/conversations')).body.some((v: any) => v.id === conv)).toBe(false);
    expect(JSON.stringify((await a.get('/api/users')).body)).not.toContain('Hidden Person');
  });
});
