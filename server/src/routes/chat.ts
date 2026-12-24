/**
 * Chat REST API (/api/chat). Every conversation, message and file is reached only through the caller's own active membership.
 * Message text is stored and returned as plain text and is never written to logs or the audit trail.
 */
import fs from 'fs';
import { Router, type Request, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { DateTime } from 'luxon';
import multer from 'multer';
import { audit } from '../lib/audit';
import { config } from '../lib/config';
import { prisma } from '../lib/db';
import { ah, badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { orgTz } from '../lib/time';
import * as calls from '../services/chat/calls';
import {
  activeUsers, announcePresence, bell, clean, conversationFor, conversationsFor, exec, HAS_CHAT, hiddenIds, inTx, insertMessage, isUnique, isUuid, like, LIMITS, list, loadMe, loadMessage, loadMessages,
  member, memberIds, none, one, orNull, presenceOf, pushConversation, pushMessage, requiredText, requireMe, rows, S, seqOf, systemMessage, uid, userIds, uuidOr404, visibleMessage, type ChatMe, type Member,
} from '../services/chat/core';
import { CATEGORY } from '../services/chat/core';
import { chatUpload, checkContent, deleteFilesOf, discard, discardIfUnused, displayName, extOf, MIME, scanWorker, storedPath } from '../services/chat/files';
import { push } from '../services/chat/hub';
import { pendingFull, pushScheduled, scheduledRows, TITLE } from '../services/chat/scheduled';

export const chatRouter = Router();
const r = chatRouter;
type Handler = (req: Request, me: ChatMe) => Promise<unknown>;
/** Runs a handler for a chat user; undefined means "no content". */
const on = (fn: Handler): RequestHandler => ah(async (req, res) => { const out = await fn(req, await requireMe(req.user!.id)); if (out === undefined) res.status(204).end(); else res.json(out); });
const limit = (max: number, seconds: number) => rateLimit({ windowMs: seconds * 1000, limit: max, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `u${(req as Request).user!.id}`, handler: (_q, res) => { res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'You are doing that too quickly. Wait a moment and try again.' } }); } });
const sendLimit = limit(30, 10), uploadLimit = limit(20, 60), searchLimit = limit(40, 60), callLimit = limit(20, 60);
const PERSON = S`u.id, u.name, u.employeeCode code, d.name department, u.designation`;
type Person = { id: number; name: string; code: string | null; department: string | null; designation: string | null };
async function withPresence<T extends Person>(people: T[], me: number) { const p = await presenceOf(people.map((x) => x.id), me); return people.map((x) => ({ ...x, id: String(x.id), presence: p.get(x.id) ?? null })); }
const date = (v: unknown, label: string) => { if (v === undefined || v === null || v === '') return null; const d = new Date(String(v)); if (Number.isNaN(d.getTime())) throw badRequest(`${label} is not a valid date.`); return d; };

// ---- Status and preferences ---------------------------------------------------------------------------------------------
type Pref = { availability: string; showLastSeen: boolean; soundsOn: boolean; quietEnabled: boolean; quietStart: string; quietEnd: string; quietDays: number; quietCallPolicy: string; quietAllowMentions: boolean; quietAllowUrgent: boolean };
const PREF: Pref = { availability: 'AVAILABLE', showLastSeen: true, soundsOn: true, quietEnabled: false, quietStart: '22:00', quietEnd: '07:00', quietDays: 127, quietCallPolicy: 'SILENT', quietAllowMentions: true, quietAllowUrgent: true };
/** start < end: within one day; start > end: overnight (the day it starts on must be ticked); equal: the whole ticked day. */
export function quietNow(p: Pref, now: DateTime) {
  if (!p.quietEnabled) return false;
  const ticked = (d: DateTime) => (p.quietDays & (1 << (d.weekday - 1))) !== 0;
  const t = now.toFormat('HH:mm');
  if (p.quietStart === p.quietEnd) return ticked(now);
  if (p.quietStart < p.quietEnd) return ticked(now) && t >= p.quietStart && t < p.quietEnd;
  return (t >= p.quietStart && ticked(now)) || (t < p.quietEnd && ticked(now.minus({ days: 1 })));
}
async function preferences(me: number) {
  const p = (await one<Pref>(S`SELECT availability, showLastSeen, soundsOn, quietEnabled, quietStart, quietEnd, quietDays, quietCallPolicy, quietAllowMentions, quietAllowUrgent FROM MST_ChatUserPreference WHERE userId = ${me}`)) ?? PREF;
  const timeZone = orgTz();
  return { ...p, timeZone, quietNow: quietNow(p, DateTime.now().setZone(timeZone)) };
}
r.get('/status', ah(async (req, res) => {
  if (!config.chatEnabled) return res.json({ enabled: false, reason: 'DISABLED' });
  const me = await loadMe(req.user!.id);
  if (!me) return res.json({ enabled: false, reason: 'NO_ACCESS' });
  const unread = await one(S`SELECT COUNT(CASE WHEN n > 0 OR markedUnread = 1 THEN 1 END) conversations, ISNULL(SUM(n), 0) messages FROM (
    SELECT p.markedUnread, (SELECT COUNT(*) FROM (SELECT TOP (100) 1 x FROM TRN_ChatMessage m WHERE m.conversationId = p.conversationId AND m.id > p.lastRead AND m.id > p.visibleFrom AND m.kind <> 'SYSTEM' AND m.senderId <> ${me.id} AND m.deletedAt IS NULL) t) n
    FROM TRN_ChatParticipant p WHERE p.userId = ${me.id} AND p.leftAt IS NULL AND p.isArchived = 0 AND (p.mutedUntil IS NULL OR p.mutedUntil <= SYSUTCDATETIME())) x`);
  res.json({ enabled: true, me: { id: String(me.id), name: me.name }, unread, preferences: await preferences(me.id), calls: calls.callsOn(), advanced: true,
    limits: { bodyMax: LIMITS.bodyMax, maxUploadMb: config.CHAT_MAX_UPLOAD_MB, editMinutes: LIMITS.editMinutes, deleteMinutes: LIMITS.deleteMinutes, maxGroupMembers: LIMITS.maxGroupMembers } });
}));
r.get('/me/preferences', on((_q, me) => preferences(me.id)));
r.put('/me/preferences', on(async (req, me) => {
  const b = req.body ?? {};
  const cur = await preferences(me.id);
  const pick = <T extends string>(k: keyof Pref, allowed: T[]) => { const v = b[k]; if (v === undefined || v === null) return cur[k] as T; const u = String(v).trim().toUpperCase() as T; if (!allowed.includes(u)) throw badRequest(`Choose one of: ${allowed.join(', ')}.`); return u; };
  const bool = (k: keyof Pref) => (typeof b[k] === 'boolean' ? b[k] : cur[k]) as boolean;
  const time = (k: keyof Pref) => { const v = b[k]; if (v === undefined || v === null) return cur[k] as string; if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw badRequest('Use a time such as 22:00 (24-hour).'); return String(v); };
  const days = b.quietDays === undefined || b.quietDays === null ? cur.quietDays : Number(b.quietDays);
  if (!Number.isInteger(days) || days < 0 || days > 127) throw badRequest('Choose the quiet days again.');
  const p: Pref = { availability: pick('availability', ['AVAILABLE', 'BUSY', 'DND', 'AWAY', 'BRB', 'APPEAR_OFFLINE']), showLastSeen: bool('showLastSeen'), soundsOn: bool('soundsOn'), quietEnabled: bool('quietEnabled'), quietStart: time('quietStart'), quietEnd: time('quietEnd'), quietDays: days, quietCallPolicy: pick('quietCallPolicy', ['RING', 'SILENT']), quietAllowMentions: bool('quietAllowMentions'), quietAllowUrgent: bool('quietAllowUrgent') };
  await exec(S`INSERT MST_ChatUserPreference (userId) SELECT ${me.id} WHERE NOT EXISTS (SELECT 1 FROM MST_ChatUserPreference WHERE userId = ${me.id})`).catch((e) => { if (!isUnique(e)) throw e; });
  await exec(S`UPDATE MST_ChatUserPreference SET availability = ${p.availability}, showLastSeen = ${p.showLastSeen}, soundsOn = ${p.soundsOn}, quietEnabled = ${p.quietEnabled}, quietStart = ${p.quietStart}, quietEnd = ${p.quietEnd}, quietDays = ${p.quietDays},
    quietCallPolicy = ${p.quietCallPolicy}, quietAllowMentions = ${p.quietAllowMentions}, quietAllowUrgent = ${p.quietAllowUrgent} WHERE userId = ${me.id}`);
  await announcePresence([me.id]);
  const out = await preferences(me.id);
  push([me.id], 'preferences', out);
  return out;
}));
r.get('/people', searchLimit, on(async (req, me) => {
  const t = like(req.query.search);
  const people = await rows<Person>(S`SELECT TOP (30) ${PERSON} FROM MST_User u LEFT JOIN MST_Department d ON d.id = u.departmentId WHERE u.isActive = 1 AND ${HAS_CHAT} AND u.id <> ${me.id} AND u.id NOT IN (${list(await hiddenIds())})
    ${t ? S`AND (u.name LIKE ${t} OR u.employeeCode LIKE ${t} OR d.name LIKE ${t} OR u.designation LIKE ${t})` : none} ORDER BY u.name`);
  return withPresence(people, me.id);
}));
r.get('/presence', on(async (req, me) => {
  const wanted = userIds(String(req.query.ids ?? '').split(','), 100);
  if (!wanted.length) return [];
  const known = await rows<{ id: number }>(S`SELECT DISTINCT o.userId id FROM TRN_ChatParticipant p JOIN TRN_ChatParticipant o ON o.conversationId = p.conversationId AND o.leftAt IS NULL WHERE p.userId = ${me.id} AND p.leftAt IS NULL AND o.userId IN (${list(wanted)})`);
  const p = await presenceOf(known.map((k) => k.id), me.id);
  return known.map((k) => ({ userId: String(k.id), presence: p.get(k.id) }));
}));

// ---- Conversations ------------------------------------------------------------------------------------------------------
async function selfUpdated(me: number, id: number) { const dto = await conversationFor(me, id); push([me], 'conversation.updated', dto); return dto; }
/** A change to a group: its line in the chat is saved with the change and pushed after the commit. */
async function groupChange(m: Member, change: (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => Promise<string | null>) {
  const line = await inTx(async (tx) => { const text = await change(tx); return text ? systemMessage(tx, m.id, text) : null; });
  if (line) await pushMessage(m.id, 'message.new', line);
}
const names = (n: string[]) => (n.length < 2 ? n[0] ?? '' : n.length <= 4 ? `${n.slice(0, -1).join(', ')} and ${n.at(-1)}` : `${n.slice(0, 3).join(', ')} and ${n.length - 3} others`);
const addedBell = (me: ChatMe, conv: string, name: string, ids: number[]) => bell(ids, `${me.name} added you to ${name}`, 'Open the group to say hello.', `/chat?c=${conv}`, 'GROUP_ADDED');
async function groupAdmin(req: Request, me: ChatMe, what: string) {
  const m = await member(req.params.id, me.id);
  if (m.type !== 'GROUP') throw conflict('This is possible in groups only.');
  if (m.role !== 'ADMIN') throw forbidden(`Only group admins can ${what}.`);
  return m;
}
r.get('/conversations', on((_q, me) => conversationsFor(me.id)));
r.get('/conversations/:id', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const people = await rows<Person & { role: string; readSeq: number; deliveredSeq: number; visibleFromSeq: number; joinedUtc: Date }>(S`SELECT ${PERSON}, p.role, p.lastRead readSeq, p.lastDelivered deliveredSeq, p.visibleFrom visibleFromSeq, p.joinedAt joinedUtc
    FROM TRN_ChatParticipant p JOIN MST_User u ON u.id = p.userId LEFT JOIN MST_Department d ON d.id = u.departmentId WHERE p.conversationId = ${m.id} AND p.leftAt IS NULL ORDER BY p.role, u.name`);
  return { conversation: await conversationFor(me.id, m.id), members: (await withPresence(people, me.id)).map((p) => ({ ...p, me: p.id === String(me.id) })) };
}));
r.post('/direct', on(async (req, me) => {
  const other = userIds([req.body?.userId])[0];
  if (!other) throw notFound('Employee not found');
  if (other === me.id) throw conflict('You cannot start a chat with yourself.');
  await activeUsers([other]);
  const key = `${Math.min(me.id, other)}:${Math.max(me.id, other)}`;
  const find = () => one<{ id: number }>(S`SELECT id FROM TRN_ChatConversation WHERE directKey = ${key}`);
  const c = (await find()) ?? (await inTx(async (tx) => {
    const n = (await one<{ id: number }>(S`INSERT TRN_ChatConversation (type, directKey, createdById) OUTPUT inserted.id VALUES ('DIRECT', ${key}, ${me.id})`, tx))!;
    await exec(S`INSERT TRN_ChatParticipant (conversationId, userId, addedById) VALUES (${n.id}, ${me.id}, ${me.id}), (${n.id}, ${other}, ${me.id})`, tx);
    return n;
  }).catch(async (e) => { if (!isUnique(e)) throw e; return (await find())!; }));
  return conversationFor(me.id, c.id);
}));
r.post('/groups', on(async (req, me) => {
  const name = requiredText(req.body?.name, 80, 'Group name', false);
  const description = clean(req.body?.description, true).slice(0, 500) || null;
  const ids = userIds(req.body?.memberIds, 1000).filter((u) => u !== me.id);
  if (!ids.length) throw badRequest('Add at least one colleague.');
  if (ids.length + 1 > LIMITS.maxGroupMembers) throw badRequest(`A group can have at most ${LIMITS.maxGroupMembers} members.`);
  await activeUsers(ids);
  const c = await inTx(async (tx) => {
    const n = (await one<{ id: number; publicId: string }>(S`INSERT TRN_ChatConversation (type, name, description, createdById) OUTPUT inserted.id, LOWER(CONVERT(CHAR(36), inserted.publicId)) publicId VALUES ('GROUP', ${name}, ${orNull(description)}, ${me.id})`, tx))!;
    await exec(S`INSERT TRN_ChatParticipant (conversationId, userId, role, addedById) VALUES (${n.id}, ${me.id}, 'ADMIN', ${me.id})`, tx);
    for (const u of ids) await exec(S`INSERT TRN_ChatParticipant (conversationId, userId, addedById) VALUES (${n.id}, ${u}, ${me.id})`, tx);
    await systemMessage(tx, n.id, `${me.name} created the group "${name}"`);
    await audit(tx, me.id, 'chat.group_created', 'ChatConversation', n.publicId, { members: ids.length + 1 });
    return n;
  });
  await pushConversation(c.id, [...ids, me.id], 'conversation.added');
  await addedBell(me, c.publicId, name, ids);
  return conversationFor(me.id, c.id);
}));
r.put('/conversations/:id', on(async (req, me) => {
  const m = await groupAdmin(req, me, 'change the group details');
  const name = requiredText(req.body?.name, 80, 'Group name', false);
  const description = clean(req.body?.description, true).slice(0, 500) || null;
  await groupChange(m, async (tx) => {
    const old = (await one<{ name: string; description: string | null }>(S`SELECT name, description FROM TRN_ChatConversation WHERE id = ${m.id}`, tx))!;
    await exec(S`UPDATE TRN_ChatConversation SET name = ${name}, description = ${orNull(description)} WHERE id = ${m.id}`, tx);
    return old.name !== name ? `${me.name} renamed the group to "${name}"` : old.description !== description ? `${me.name} changed the group description` : null;
  });
  await pushConversation(m.id, await memberIds(m.id));
  return conversationFor(me.id, m.id);
}));
r.post('/conversations/:id/pin', on(async (req, me) => { const m = await member(req.params.id, me.id); await exec(S`UPDATE TRN_ChatParticipant SET isPinned = ${req.body?.on === true} WHERE conversationId = ${m.id} AND userId = ${me.id}`); return selfUpdated(me.id, m.id); }));
r.post('/conversations/:id/archive', on(async (req, me) => { const m = await member(req.params.id, me.id); await exec(S`UPDATE TRN_ChatParticipant SET isArchived = ${req.body?.on === true} WHERE conversationId = ${m.id} AND userId = ${me.id}`); return selfUpdated(me.id, m.id); }));
r.post('/conversations/:id/mute', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const minutes = Number(req.body?.minutes);
  const until = req.body?.forever === true ? new Date('9999-12-31T00:00:00Z') : Number.isInteger(minutes) && minutes > 0 && minutes <= 525_600 ? new Date(Date.now() + minutes * 60_000) : null;
  await exec(S`UPDATE TRN_ChatParticipant SET mutedUntil = ${orNull(until)} WHERE conversationId = ${m.id} AND userId = ${me.id}`);
  return selfUpdated(me.id, m.id);
}));
r.post('/conversations/:id/read', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const seq = seqOf(req.body?.seq);
  if (seq === null) throw badRequest('seq is required.');
  const changed = await exec(S`UPDATE p SET lastRead = CASE WHEN ${seq} > p.lastRead THEN ${seq} ELSE p.lastRead END, lastDelivered = CASE WHEN ${seq} > p.lastDelivered THEN ${seq} ELSE p.lastDelivered END, markedUnread = 0
    FROM TRN_ChatParticipant p JOIN TRN_ChatConversation c ON c.id = p.conversationId WHERE p.conversationId = ${m.id} AND p.userId = ${me.id} AND ${seq} <= ISNULL(c.lastMessageId, 0) AND (p.lastRead < ${seq} OR p.markedUnread = 1)`);
  if (changed) { push(await memberIds(m.id), 'receipt', { conversationId: m.publicId, userId: String(me.id), readSeq: seq, deliveredSeq: seq }); await selfUpdated(me.id, m.id); }
}));
r.post('/conversations/:id/mark-unread', on(async (req, me) => { const m = await member(req.params.id, me.id); await exec(S`UPDATE TRN_ChatParticipant SET markedUnread = 1 WHERE conversationId = ${m.id} AND userId = ${me.id}`); return selfUpdated(me.id, m.id); }));
r.post('/delivered', on(async (_q, me) => {
  const changed = await rows<{ conversationId: number; seq: number; publicId: string }>(S`UPDATE p SET lastDelivered = c.lastMessageId OUTPUT inserted.conversationId, inserted.lastDelivered seq, LOWER(CONVERT(CHAR(36), c.publicId)) publicId
    FROM TRN_ChatParticipant p JOIN TRN_ChatConversation c ON c.id = p.conversationId WHERE p.userId = ${me.id} AND p.leftAt IS NULL AND p.lastDelivered < c.lastMessageId`);
  for (const x of changed) push((await memberIds(x.conversationId)).filter((u) => u !== me.id), 'receipt', { conversationId: x.publicId, userId: String(me.id), deliveredSeq: x.seq, readSeq: null });
}));

// ---- Members ------------------------------------------------------------------------------------------------------------
r.post('/conversations/:id/members', on(async (req, me) => {
  const m = await groupAdmin(req, me, 'add people');
  const users = await activeUsers(userIds(req.body?.userIds));
  let before: number[] = [], adding: typeof users = [];
  await groupChange(m, async (tx) => {
    const { last } = (await one<{ last: number }>(S`SELECT ISNULL(lastMessageId, 0) last FROM TRN_ChatConversation WITH (UPDLOCK) WHERE id = ${m.id}`, tx))!;
    before = await memberIds(m.id, tx);
    adding = users.filter((u) => !before.includes(u.id));
    if (!adding.length) throw conflict('They are already in the group.');
    if (before.length + adding.length > LIMITS.maxGroupMembers) throw conflict(`A group can have at most ${LIMITS.maxGroupMembers} members.`);
    // New members see the conversation from now on, not its earlier history.
    for (const u of adding) {
      if (!(await exec(S`UPDATE TRN_ChatParticipant SET leftAt = NULL, role = 'MEMBER', joinedAt = SYSUTCDATETIME(), addedById = ${me.id}, visibleFrom = ${last}, lastRead = ${last}, lastDelivered = ${last}, isArchived = 0, markedUnread = 0 WHERE conversationId = ${m.id} AND userId = ${u.id}`, tx)))
        await exec(S`INSERT TRN_ChatParticipant (conversationId, userId, addedById, visibleFrom, lastRead, lastDelivered) VALUES (${m.id}, ${u.id}, ${me.id}, ${last}, ${last}, ${last})`, tx);
    }
    await audit(tx, me.id, 'chat.members_added', 'ChatConversation', m.publicId, { added: adding.map((u) => u.id) });
    return `${me.name} added ${names(adding.map((u) => u.name))}`;
  });
  await pushConversation(m.id, adding.map((u) => u.id), 'conversation.added');
  await pushConversation(m.id, before);
  await addedBell(me, m.publicId, m.name ?? 'a group', adding.map((u) => u.id));
}));
type Target = { userId: number; role: string; name: string };
/** Reads the member with the group's rows locked, so two changes at once can never leave a group without an admin. */
async function lockedMember(tx: any, m: Member, userId: unknown) {
  const all = await rows<Target>(S`SELECT p.userId, p.role, u.name FROM TRN_ChatParticipant p WITH (UPDLOCK, HOLDLOCK) JOIN MST_User u ON u.id = p.userId WHERE p.conversationId = ${m.id} AND p.leftAt IS NULL`, tx);
  const t = all.find((x) => String(x.userId) === String(userId));
  if (!t) throw notFound('Member not found');
  return { t, all, lastAdmin: t.role === 'ADMIN' && all.filter((x) => x.role === 'ADMIN').length === 1 };
}
r.delete('/conversations/:id/members/:userId', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  if (m.type !== 'GROUP') throw conflict('You cannot leave a direct chat. Archive it instead.');
  const self = req.params.userId === String(me.id);
  if (!self && m.role !== 'ADMIN') throw forbidden('Only group admins can remove people.');
  let gone = 0;
  await groupChange(m, async (tx) => {
    const { t, all, lastAdmin } = await lockedMember(tx, m, req.params.userId);
    if (lastAdmin && all.length > 1) throw conflict(self ? 'You are the only admin. Make someone else an admin before you leave the group.' : 'A group needs at least one admin.');
    gone = t.userId;
    await exec(S`UPDATE TRN_ChatParticipant SET leftAt = SYSUTCDATETIME(), isPinned = 0 WHERE conversationId = ${m.id} AND userId = ${gone}`, tx);
    await audit(tx, me.id, self ? 'chat.group_left' : 'chat.member_removed', 'ChatConversation', m.publicId, { member: gone });
    return self ? `${me.name} left the group` : `${me.name} removed ${t.name}`;
  });
  push([gone], 'conversation.removed', { id: m.publicId });
  await pushConversation(m.id, await memberIds(m.id));
}));
r.put('/conversations/:id/members/:userId/role', on(async (req, me) => {
  const m = await groupAdmin(req, me, 'change roles');
  const role = String(req.body?.role ?? '').toUpperCase();
  if (role !== 'ADMIN' && role !== 'MEMBER') throw badRequest('Choose Admin or Member.');
  await groupChange(m, async (tx) => {
    const { t, lastAdmin } = await lockedMember(tx, m, req.params.userId);
    if (t.role === role) return null;
    if (lastAdmin) throw conflict('A group needs at least one admin.');
    await exec(S`UPDATE TRN_ChatParticipant SET role = ${role} WHERE conversationId = ${m.id} AND userId = ${t.userId}`, tx);
    await audit(tx, me.id, 'chat.member_role', 'ChatConversation', m.publicId, { member: t.userId, role });
    return role === 'ADMIN' ? `${me.name} made ${t.name} an admin` : `${me.name} removed ${t.name} as admin`;
  });
  await pushConversation(m.id, await memberIds(m.id));
}));

// ---- Messages -----------------------------------------------------------------------------------------------------------
r.get('/conversations/:id/messages', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const take = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const after = seqOf(req.query.after), before = seqOf(req.query.before), around = seqOf(req.query.around);
  if (after !== null) {
    const ids = (await rows<{ id: number }>(S`SELECT TOP (${take + 1}) id FROM TRN_ChatMessage WHERE conversationId = ${m.id} AND id > ${Math.max(after, m.visibleFrom)} ORDER BY id`)).map((x) => x.id);
    return { items: await loadMessages(ids.slice(0, take), me.id, m.visibleFrom), hasOlder: true, hasNewer: ids.length > take };
  }
  // Around a search result: half a page of its own conversation after it, the rest before.
  const next = around === null ? [] : (await rows<{ id: number }>(S`SELECT TOP (${Math.floor(take / 2) + 1}) id FROM TRN_ChatMessage WHERE conversationId = ${m.id} AND id > ${Math.max(around, m.visibleFrom)} ORDER BY id`)).map((x) => x.id);
  const newer = next.slice(0, Math.floor(take / 2));
  const ceiling = around !== null ? around + 1 : before ?? 2147483647;
  const room = take - newer.length;
  const ids = (await rows<{ id: number }>(S`SELECT TOP (${room + 1}) id FROM TRN_ChatMessage WHERE conversationId = ${m.id} AND id > ${m.visibleFrom} AND id < ${ceiling} ORDER BY id DESC`)).map((x) => x.id);
  return { items: await loadMessages([...ids.slice(0, room), ...newer], me.id, m.visibleFrom), hasOlder: ids.length > room, hasNewer: next.length > newer.length };
}));
r.post('/conversations/:id/messages', sendLimit, on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const b = req.body ?? {};
  const { id } = await insertMessage(me, m, { kind: 'TEXT', body: requiredText(b.body, LIMITS.bodyMax, 'Message'), clientId: isUuid(b.clientMessageId) ? b.clientMessageId : null, replyToId: b.replyToId, mentionIds: userIds(b.mentionIds), mentionAll: b.mentionAll === true });
  return loadMessage(id, me.id, m.visibleFrom);
}));
const own = (msg: { senderId: number | null; createdAt: Date }, me: ChatMe, verb: string, minutes: number) => {
  if (msg.senderId !== me.id) throw forbidden(`You can ${verb} only your own messages.`);
  if (Date.now() - msg.createdAt.getTime() > minutes * 60_000) throw conflict(verb === 'edit' ? `Messages can be edited for ${minutes} minutes after sending.` : `Messages can be deleted for everyone within ${minutes} minutes of sending.`);
};
r.put('/messages/:id', sendLimit, on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  own(msg, me, 'edit', LIMITS.editMinutes);
  if (msg.kind !== 'TEXT') throw conflict('Only text messages can be edited.');
  const body = requiredText(req.body?.body, LIMITS.bodyMax, 'Message');
  await exec(S`UPDATE TRN_ChatMessage SET body = ${body}, editedAt = SYSUTCDATETIME() WHERE id = ${msg.id} AND deletedAt IS NULL`);
  await pushMessage(msg.conversationId, 'message.updated', msg.id);
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
r.delete('/messages/:id', on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  own(msg, me, 'delete', LIMITS.deleteMinutes);
  // The text and any attachment are removed for good.
  const { files, unpinned } = await inTx(async (tx) => {
    await exec(S`UPDATE TRN_ChatMessage SET body = NULL, deletedAt = SYSUTCDATETIME() WHERE id = ${msg.id}`, tx);
    await exec(S`DELETE TRN_ChatReaction WHERE messageId = ${msg.id}`, tx);
    return { unpinned: await exec(S`DELETE TRN_ChatPinned WHERE messageId = ${msg.id}`, tx), files: await deleteFilesOf(msg.id, tx) };
  });
  for (const f of files) await discardIfUnused(f.storageKey);
  const members = await memberIds(msg.conversationId);
  await pushMessage(msg.conversationId, 'message.updated', msg.id);
  if (unpinned) push(members, 'pins.updated', { conversationId: msg.conv });
  await pushConversation(msg.conversationId, members);
}));
const isEmoji = (s: string) => s.length > 0 && s.length <= 16 && !/[\p{L}\s<>&"']/u.test(s) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s);
r.post('/messages/:id/reactions', sendLimit, on(async (req, me) => {
  const emoji = String(req.body?.emoji ?? '').trim();
  if (!isEmoji(emoji)) throw badRequest('Choose an emoji.');
  const msg = await visibleMessage(req.params.id, me.id);
  if (msg.kind === 'SYSTEM') throw notFound('Message not found');
  if (!(await exec(S`DELETE TRN_ChatReaction WHERE messageId = ${msg.id} AND userId = ${me.id} AND emoji = ${emoji}`))) {
    if ((await one<{ n: number }>(S`SELECT COUNT(*) n FROM TRN_ChatReaction WHERE messageId = ${msg.id} AND userId = ${me.id}`))!.n >= 10) throw conflict('You can add at most 10 reactions to a message.');
    await exec(S`INSERT TRN_ChatReaction (messageId, userId, emoji) VALUES (${msg.id}, ${me.id}, ${emoji})`).catch((e) => { if (!isUnique(e)) throw e; });
  }
  await pushMessage(msg.conversationId, 'message.updated', msg.id);
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
r.post('/messages/:id/forward', sendLimit, on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  if (msg.kind === 'SYSTEM') throw notFound('Message not found');
  const targets = [...new Set<unknown>(Array.isArray(req.body?.conversationIds) ? req.body.conversationIds : [])];
  if (!targets.length || targets.length > 10) throw badRequest('Choose between 1 and 10 chats.');
  const src = (await one<{ body: string | null; fileId: number | null }>(S`SELECT m.body, f.id fileId FROM TRN_ChatMessage m LEFT JOIN TRN_ChatFile f ON f.messageId = m.id AND f.deletedAt IS NULL WHERE m.id = ${msg.id}`))!;
  if (msg.kind === 'FILE' && !src.fileId) throw conflict('This attachment is no longer available.');
  const chats: Member[] = [];
  for (const t of targets) chats.push(await member(t, me.id));
  const sent = [];
  for (const m of chats) {
    const { id } = await insertMessage(me, m, { kind: msg.kind as 'TEXT' | 'FILE', body: src.body, forwarded: true, extra: src.fileId ? (tx, mid) => exec(S`INSERT TRN_ChatFile (conversationId, messageId, uploadedById, originalName, extension, size, storageKey, scanStatus, scanAttempts)
      SELECT ${m.id}, ${mid}, ${me.id}, originalName, extension, size, storageKey, scanStatus, scanAttempts FROM TRN_ChatFile WHERE id = ${src.fileId}`, tx) : undefined });
    sent.push(await loadMessage(id, me.id, m.visibleFrom));
  }
  return sent;
}));
r.get('/search', searchLimit, on(async (req, me) => {
  const q = req.query, term = like(q.q), files = q.files === 'true';
  const sender = userIds([q.senderId])[0], from = date(q.fromUtc ?? q.from, 'From'), to = date(q.toUtc ?? q.to, 'To'), before = seqOf(q.beforeSeq ?? q.before);
  if (!term && !files && !sender && !from && !to) throw badRequest('Type something to search for.');
  const conv = q.conversationId ? await member(q.conversationId, me.id) : null;
  const ids = (await rows<{ id: number }>(S`SELECT TOP (31) m.id FROM TRN_ChatParticipant p JOIN TRN_ChatMessage m ON m.conversationId = p.conversationId AND m.id > p.visibleFrom LEFT JOIN TRN_ChatFile f ON f.messageId = m.id AND f.deletedAt IS NULL
    WHERE p.userId = ${me.id} AND p.leftAt IS NULL AND m.deletedAt IS NULL AND m.kind <> 'SYSTEM' ${conv ? S`AND p.conversationId = ${conv.id}` : none} ${before !== null ? S`AND m.id < ${before}` : none} ${sender ? S`AND m.senderId = ${sender}` : none}
    ${from ? S`AND m.createdAt >= ${from}` : none} ${to ? S`AND m.createdAt < ${to}` : none} ${files ? S`AND f.id IS NOT NULL` : none} ${term ? S`AND (m.body LIKE ${term} OR f.originalName LIKE ${term})` : none} ORDER BY m.id DESC`)).map((x) => x.id);
  // Results span conversations: quotes are left out (opening the result shows them in context).
  return { items: (await loadMessages(ids.slice(0, 30), me.id, 2147483647)).reverse(), hasMore: ids.length > 30 };
}));

// ---- Files --------------------------------------------------------------------------------------------------------------
const receive: RequestHandler = (req, res, next) => chatUpload(req, res, (e: unknown) => next(e instanceof multer.MulterError ? new HttpError(e.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'UPLOAD_ERROR', e.code === 'LIMIT_FILE_SIZE' ? `The file is larger than ${config.CHAT_MAX_UPLOAD_MB} MB.` : 'The file could not be uploaded.') : e));
/** Membership is checked before a single byte is stored. */
const memberFirst: RequestHandler = ah(async (req, _res, next) => { await member(req.params.id, (await requireMe(req.user!.id)).id); next(); });
const kickScan = () => void scanWorker().catch((e) => console.error('[chat] scan', e.message));
r.post('/conversations/:id/files', uploadLimit, memberFirst, receive, on(async (req, me) => {
  const f = req.file;
  if (!f) throw badRequest('Choose a file to send.');
  let used = false;
  try {
    const m = await member(req.params.id, me.id);
    const name = displayName(f.originalname), ext = extOf(name);
    if (!CATEGORY[ext]) throw badRequest('This type of file cannot be shared.');
    await checkContent(f.path, ext);
    const body = clean(req.body?.body, true) || null;
    if (body && body.length > LIMITS.bodyMax) throw badRequest(`The caption can be at most ${LIMITS.bodyMax} characters.`);
    const { id, created } = await insertMessage(me, m, { kind: 'FILE', body, clientId: isUuid(req.body?.clientMessageId) ? req.body.clientMessageId : null, replyToId: req.body?.replyToId || null,
      extra: (tx, mid) => exec(S`INSERT TRN_ChatFile (conversationId, messageId, uploadedById, originalName, extension, size, storageKey) VALUES (${m.id}, ${mid}, ${me.id}, ${name}, ${ext}, ${f.size}, ${f.filename})`, tx) });
    used = created;
    kickScan();
    return await loadMessage(id, me.id, m.visibleFrom);
  } finally { if (!used) await discard(f.filename); }
}));
async function setImage(m: Member, line: string, insert?: (tx: any) => Promise<number>) {
  let old: { id: number; storageKey: string } | undefined;
  await groupChange(m, async (tx) => {
    old = await one(S`SELECT f.id, f.storageKey FROM TRN_ChatConversation c JOIN TRN_ChatFile f ON f.id = c.imageFileId WHERE c.id = ${m.id}`, tx);
    const id = insert ? await insert(tx) : null;
    await exec(S`UPDATE TRN_ChatConversation SET imageFileId = ${orNull(id)} WHERE id = ${m.id}`, tx);
    if (old) await exec(S`UPDATE TRN_ChatFile SET deletedAt = SYSUTCDATETIME() WHERE id = ${old.id}`, tx);
    return insert || old ? line : null;
  });
  if (old) await discardIfUnused(old.storageKey);
  push(await memberIds(m.id), 'conversation.changed', { id: m.publicId });
}
r.post('/conversations/:id/image', uploadLimit, memberFirst, receive, on(async (req, me) => {
  const f = req.file;
  if (!f) throw badRequest('Choose a picture.');
  let used = false;
  try {
    const m = await groupAdmin(req, me, 'change the group picture');
    const name = displayName(f.originalname), ext = extOf(name);
    if (CATEGORY[ext] !== 'IMAGE') throw badRequest('Choose a picture (PNG, JPG, GIF or WEBP).');
    if (f.size > 5 * 1024 * 1024) throw badRequest('The picture is larger than 5 MB.');
    await checkContent(f.path, ext);
    await setImage(m, `${me.name} changed the group picture`, async (tx) => (await one<{ id: number }>(S`INSERT TRN_ChatFile (conversationId, uploadedById, originalName, extension, size, storageKey) OUTPUT inserted.id VALUES (${m.id}, ${me.id}, ${name}, ${ext}, ${f.size}, ${f.filename})`, tx))!.id);
    used = true;
    kickScan();
  } finally { if (!used) await discard(f.filename); }
}));
r.delete('/conversations/:id/image', on(async (req, me) => setImage(await groupAdmin(req, me, 'change the group picture'), `${me.name} removed the group picture`)));
r.get('/files/:id', ah(async (req, res) => {
  const me = await requireMe(req.user!.id);
  const f = await one<{ originalName: string; extension: string; size: number; storageKey: string; scanStatus: string }>(S`SELECT f.originalName, f.extension, f.size, f.storageKey, f.scanStatus FROM TRN_ChatFile f JOIN TRN_ChatConversation c ON c.id = f.conversationId
    JOIN TRN_ChatParticipant p ON p.conversationId = f.conversationId AND p.userId = ${me.id} AND p.leftAt IS NULL LEFT JOIN TRN_ChatMessage m ON m.id = f.messageId
    WHERE f.publicId = ${uuidOr404(req.params.id, 'File')} AND f.deletedAt IS NULL AND ((f.messageId IS NULL AND c.imageFileId = f.id) OR (m.deletedAt IS NULL AND m.id > p.visibleFrom))`);
  if (!f) throw notFound('File not found');
  if (f.scanStatus === 'PENDING') throw conflict('The file is still being checked by the antivirus. Try again in a moment.');
  if (f.scanStatus !== 'CLEAN') throw forbidden('This file was blocked by the antivirus.');
  const file = storedPath(f.storageKey);
  if (!fs.existsSync(file)) throw notFound('File not found');
  const inline = (req.query.inline === '1' || req.query.inline === 'true') && !!MIME[f.extension];
  const ascii = f.originalName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.setHeader('Content-Type', MIME[f.extension] ?? 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.originalName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (inline) res.setHeader('Content-Security-Policy', f.extension === 'pdf' ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'" : "default-src 'none'; frame-ancestors 'none'");
  else await audit(prisma, me.id, 'chat.file_downloaded', 'ChatFile', String(req.params.id), { extension: f.extension, size: f.size });
  res.sendFile(file, { dotfiles: 'allow', cacheControl: false, headers: { 'Cache-Control': inline ? 'private, max-age=3600' : 'private, no-store' } });
}));

// ---- Saved, pinned, mentions, favourites --------------------------------------------------------------------------------
const plain = (msg: { kind: string }, what: string) => { if (msg.kind === 'SYSTEM') throw badRequest(`This message cannot be ${what}.`); };
r.post('/messages/:id/save', on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  plain(msg, 'saved');
  await exec(S`INSERT TRN_ChatSaved (userId, messageId) SELECT ${me.id}, ${msg.id} WHERE NOT EXISTS (SELECT 1 FROM TRN_ChatSaved WHERE userId = ${me.id} AND messageId = ${msg.id})`).catch((e) => { if (!isUnique(e)) throw e; });
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
r.delete('/messages/:id/save', on(async (req, me) => {
  // Also for a message the caller can no longer see (nothing about it is returned).
  await exec(S`DELETE s FROM TRN_ChatSaved s JOIN TRN_ChatMessage m ON m.id = s.messageId WHERE s.userId = ${me.id} AND m.publicId = ${uuidOr404(req.params.id, 'Message')}`);
  const msg = await visibleMessage(req.params.id, me.id);
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
type Listed = { id: number; visibleFrom: number; at: Date; key: number; conv: string; title: string; isGroup: boolean };
const listed = async (x: Listed[], me: number) => { const out = []; for (const i of x) { const message = await loadMessage(i.id, me, i.visibleFrom); if (message) out.push({ ...i, message }); } return out; };
r.get('/saved', on(async (req, me) => {
  const t = like(req.query.search), before = seqOf(req.query.before);
  const x = await rows<Listed>(S`SELECT TOP (31) m.id, p.visibleFrom, s.savedAt at, s.id [key], ${uid('c.publicId')} conv, ${TITLE(me.id)} title, CAST(CASE WHEN c.type = 'GROUP' THEN 1 ELSE 0 END AS BIT) isGroup
    FROM TRN_ChatSaved s JOIN TRN_ChatMessage m ON m.id = s.messageId AND m.deletedAt IS NULL JOIN TRN_ChatConversation c ON c.id = m.conversationId JOIN TRN_ChatParticipant p ON p.conversationId = c.id AND p.userId = ${me.id} AND p.leftAt IS NULL AND m.id > p.visibleFrom
    LEFT JOIN TRN_ChatFile f ON f.messageId = m.id AND f.deletedAt IS NULL WHERE s.userId = ${me.id} ${before !== null ? S`AND s.id < ${before}` : none} ${t ? S`AND (m.body LIKE ${t} OR f.originalName LIKE ${t})` : none} ORDER BY s.id DESC`);
  const page = x.slice(0, 30), hasMore = x.length > 30;
  return { items: (await listed(page, me.id)).map((i) => ({ savedUtc: i.at, conversationId: i.conv, conversationTitle: i.title, isGroup: i.isGroup, message: i.message })), hasMore, next: hasMore ? String(page.at(-1)!.key) : null };
}));
r.get('/mentions', on(async (req, me) => {
  const before = seqOf(req.query.before);
  const x = await rows<Listed>(S`SELECT TOP (31) m.id, p.visibleFrom, m.createdAt at, m.id [key], ${uid('c.publicId')} conv, ${TITLE(me.id)} title, CAST(CASE WHEN c.type = 'GROUP' THEN 1 ELSE 0 END AS BIT) isGroup
    FROM TRN_ChatMessage m JOIN TRN_ChatConversation c ON c.id = m.conversationId JOIN TRN_ChatParticipant p ON p.conversationId = c.id AND p.userId = ${me.id} AND p.leftAt IS NULL AND m.id > p.visibleFrom
    WHERE m.deletedAt IS NULL AND m.senderId <> ${me.id} AND EXISTS (SELECT 1 FROM TRN_ChatMention mm WHERE mm.messageId = m.id AND (mm.userId = ${me.id} OR mm.userId IS NULL)) ${before !== null ? S`AND m.id < ${before}` : none} ORDER BY m.id DESC`);
  return { items: (await listed(x.slice(0, 30), me.id)).map((i) => ({ ...i.message, conversationTitle: i.title, isGroup: i.isGroup })), hasMore: x.length > 30 };
}));
async function pinChanged(msg: { id: number; conversationId: number; conv: string }) { await pushMessage(msg.conversationId, 'message.updated', msg.id); push(await memberIds(msg.conversationId), 'pins.updated', { conversationId: msg.conv }); }
r.post('/messages/:id/pin', on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  plain(msg, 'pinned');
  if (!(await one(S`SELECT id FROM TRN_ChatPinned WHERE messageId = ${msg.id}`))) {
    const n = await exec(S`INSERT TRN_ChatPinned (conversationId, messageId, pinnedById) SELECT ${msg.conversationId}, ${msg.id}, ${me.id} WHERE (SELECT COUNT(*) FROM TRN_ChatPinned WITH (UPDLOCK, HOLDLOCK) WHERE conversationId = ${msg.conversationId}) < ${LIMITS.maxPins}`).catch((e) => { if (!isUnique(e)) throw e; return -1; });
    if (n === 0) throw badRequest(`A conversation can have at most ${LIMITS.maxPins} pinned messages. Unpin one first.`);
    if (n > 0) await pinChanged(msg);
  }
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
r.delete('/messages/:id/pin', on(async (req, me) => {
  const msg = await visibleMessage(req.params.id, me.id);
  const pin = await one<{ by: number }>(S`SELECT pinnedById [by] FROM TRN_ChatPinned WHERE messageId = ${msg.id}`);
  if (pin && msg.type === 'GROUP' && pin.by !== me.id && msg.role !== 'ADMIN') throw forbidden('Only the person who pinned this message or a group admin can unpin it.');
  if (pin && (await exec(S`DELETE TRN_ChatPinned WHERE messageId = ${msg.id}`))) await pinChanged(msg);
  return loadMessage(msg.id, me.id, msg.visibleFrom);
}));
r.get('/conversations/:id/pins', on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const pins = await rows<{ at: Date; by: number; name: string; id: number }>(S`SELECT x.pinnedAt at, x.pinnedById [by], u.name, m.id FROM TRN_ChatPinned x JOIN TRN_ChatMessage m ON m.id = x.messageId AND m.deletedAt IS NULL AND m.id > ${m.visibleFrom} JOIN MST_User u ON u.id = x.pinnedById WHERE x.conversationId = ${m.id} ORDER BY x.id DESC`);
  const msgs = new Map((await loadMessages(pins.map((p) => p.id), me.id, m.visibleFrom)).map((x) => [x.seq, x]));
  return pins.map((p) => ({ pinnedUtc: p.at, pinnedBy: { id: String(p.by), name: p.name }, message: msgs.get(p.id) }));
}));
const favourites = async (me: number) => withPresence(await rows<Person & { sortOrder: number }>(S`SELECT ${PERSON}, f.sortOrder FROM TRN_ChatFavourite f JOIN MST_User u ON u.id = f.favouriteUserId AND u.isActive = 1 LEFT JOIN MST_Department d ON d.id = u.departmentId
  WHERE f.userId = ${me} AND ${HAS_CHAT} AND u.id NOT IN (${list(await hiddenIds())}) ORDER BY f.sortOrder, u.name`), me);
r.get('/favourites', on((_q, me) => favourites(me.id)));
r.post('/favourites/order', on(async (req, me) => {
  const first = userIds(req.body?.ids, 100);
  const all = (await rows<{ id: number }>(S`SELECT favouriteUserId id FROM TRN_ChatFavourite WHERE userId = ${me.id} ORDER BY sortOrder`)).map((x) => x.id);
  const order = [...first.filter((i) => all.includes(i)), ...all.filter((i) => !first.includes(i))];
  await inTx(async (tx) => { for (const [n, id] of order.entries()) await exec(S`UPDATE TRN_ChatFavourite SET sortOrder = ${n} WHERE userId = ${me.id} AND favouriteUserId = ${id}`, tx); });
  return favourites(me.id);
}));
r.put('/favourites/:userId', on(async (req, me) => {
  const id = userIds([req.params.userId])[0] ?? 0;
  if (id === me.id) throw badRequest('You cannot add yourself to your favourites.');
  await activeUsers([id]);
  const now = await favourites(me.id);
  if (now.some((f) => f.id === String(id))) return now;
  if (now.length >= LIMITS.maxFavourites) throw badRequest(`You can have at most ${LIMITS.maxFavourites} favourites.`);
  await exec(S`INSERT TRN_ChatFavourite (userId, favouriteUserId, sortOrder) SELECT ${me.id}, ${id}, ISNULL(MAX(sortOrder), -1) + 1 FROM TRN_ChatFavourite WHERE userId = ${me.id}`).catch((e) => { if (!isUnique(e)) throw e; });
  return favourites(me.id);
}));
r.delete('/favourites/:userId', on(async (req, me) => { await exec(S`DELETE TRN_ChatFavourite WHERE userId = ${me.id} AND favouriteUserId = ${userIds([req.params.userId])[0] ?? 0}`); return favourites(me.id); }));

// ---- Scheduled messages -------------------------------------------------------------------------------------------------
const sendAt = (v: unknown) => { const d = date(v, 'The time'); if (d && (d.getTime() < Date.now() + 55_000 || d.getTime() > Date.now() + 365 * 86_400_000)) throw badRequest('Choose a time at least 1 minute from now and at most 365 days ahead.'); return d; };
r.get('/scheduled', on(async (req, me) => {
  const state = String(req.query.state ?? 'PENDING').toUpperCase();
  const conv = req.query.conversationId ? S`AND c.publicId = ${uuidOr404(req.query.conversationId)}` : none;
  return { items: await scheduledRows(me.id, S`${state === 'ALL' ? none : S`AND x.state = ${state}`} ${conv}`, state === 'ALL' ? S`ORDER BY x.id DESC` : undefined) };
}));
r.post('/conversations/:id/scheduled', sendLimit, on(async (req, me) => {
  const m = await member(req.params.id, me.id);
  const body = requiredText(req.body?.body, LIMITS.bodyMax, 'Message');
  const at = sendAt(req.body?.sendAtUtc);
  if (!at) throw badRequest('Choose when to send the message.');
  const reply = req.body?.replyToId ? await one<{ id: number }>(S`SELECT id FROM TRN_ChatMessage WHERE publicId = ${uuidOr404(req.body.replyToId, 'Message')} AND conversationId = ${m.id} AND id > ${m.visibleFrom} AND kind <> 'SYSTEM'`) : null;
  if (req.body?.replyToId && !reply) throw notFound('The message you are replying to was not found');
  if (await pendingFull(me.id)) throw badRequest(`You can have at most ${LIMITS.maxPendingScheduled} scheduled messages waiting to be sent.`);
  const { id } = (await one<{ id: number }>(S`INSERT TRN_ChatScheduled (conversationId, senderId, body, replyToId, sendAt) OUTPUT inserted.id VALUES (${m.id}, ${me.id}, ${body}, ${orNull(reply?.id)}, ${at})`))!;
  return pushScheduled(me.id, id);
}));
async function changeScheduled(req: Request, me: ChatMe, set: ReturnType<typeof S>) {
  const x = await one<{ id: number }>(S`SELECT id FROM TRN_ChatScheduled WHERE publicId = ${uuidOr404(req.params.id, 'Scheduled message')} AND senderId = ${me.id}`);
  if (!x) throw notFound('Scheduled message not found');
  if (!(await exec(S`UPDATE TRN_ChatScheduled SET ${set}, updatedAt = SYSUTCDATETIME() WHERE id = ${x.id} AND state = 'PENDING'`))) throw conflict('Only a scheduled message that has not been sent yet can be changed or cancelled.');
  return pushScheduled(me.id, x.id);
}
r.patch('/scheduled/:id', on((req, me) => {
  const body = req.body?.body === undefined ? null : requiredText(req.body.body, LIMITS.bodyMax, 'Message');
  return changeScheduled(req, me, S`body = COALESCE(${orNull(body)}, body), sendAt = COALESCE(${orNull(sendAt(req.body?.sendAtUtc))}, sendAt)`);
}));
r.delete('/scheduled/:id', on((req, me) => changeScheduled(req, me, S`state = 'CANCELLED'`)));

// ---- Calls --------------------------------------------------------------------------------------------------------------
r.get('/calls/current', on((_q, me) => calls.current(me)));
r.get('/calls', on((req, me) => calls.history(me, req.query.beforeId, req.query.search)));
r.post('/calls', callLimit, on((req, me) => calls.start(me, req.body?.conversationId, req.body?.video === true)));
r.post('/calls/:id/accept', on((req, me) => calls.accept(me, req.params.id)));
r.post('/calls/:id/decline', on((req, me) => calls.decline(me, req.params.id)));
r.post('/calls/:id/leave', on((req, me) => calls.leave(me, req.params.id)));
r.post('/calls/:id/end', on((req, me) => calls.end(me, req.params.id)));
r.post('/calls/:id/invite', callLimit, on((req, me) => calls.invite(me, req.params.id, req.body?.userIds)));
r.post('/calls/:id/token', on((req, me) => calls.token(me, req.params.id)));
