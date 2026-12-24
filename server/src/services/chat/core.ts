/**
 * Chat core: access checks, message / conversation loading, presence. Same behaviour and JSON as Chat in MeetIQ.
 * Every conversation is reached only through `member()`: someone who is not in it gets "not found".
 * Tables: sql/TaskFlow_MSSQL_04_Chat.sql. Raw SQL (Prisma tagged templates: every value is a bound parameter).
 */
import { Prisma, prisma, type Db } from '../../lib/db';
import { config } from '../../lib/config';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors';
import { hiddenUsers } from '../hiddenAccounts';
import { isOnline, push } from './hub';

export const LIMITS = { bodyMax: 4000, editMinutes: 15, deleteMinutes: 60, maxGroupMembers: 256, maxPins: 20, maxFavourites: 50, maxMentions: 50, maxPendingScheduled: 100, maxCallParticipants: 10, ringSeconds: 45 };
export const S = Prisma.sql;
export const none = Prisma.empty;
/** An empty value is written as the keyword NULL: a NULL parameter is typed INT, which SQL Server refuses for ids, dates and COALESCE with text. */
export const orNull = (v: string | number | Date | null | undefined) => (v === null || v === undefined ? S`NULL` : S`${v}`);
export const list = (ids: (number | string)[]) => Prisma.join(ids.length ? ids : [0]);
export const uid = (col: string) => Prisma.raw(`LOWER(CONVERT(CHAR(36), ${col}))`);
export const rows = <T>(q: Prisma.Sql, db: Db = prisma) => db.$queryRaw<T[]>(q);
export const one = async <T>(q: Prisma.Sql, db: Db = prisma) => (await rows<T>(q, db))[0];
export const exec = (q: Prisma.Sql, db: Db = prisma) => db.$executeRaw(q);
export const inTx = <T>(fn: (tx: Db) => Promise<T>) => prisma.$transaction((tx) => fn(tx as unknown as Db), { timeout: 20000 });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** A malformed id is simply "not found" (never reaches SQL). */
export const uuidOr404 = (v: unknown, what = 'Conversation') => { if (!isUuid(v)) throw notFound(`${what} not found`); return v.toLowerCase(); };
export const userIds = (v: unknown, max = 256) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0 && n < 2147483647))].slice(0, max);
export const seqOf = (v: unknown) => { const n = Number(v); return v !== undefined && v !== '' && Number.isSafeInteger(n) && n >= 0 && n < 2147483647 ? n : null; };
export const like = (t: unknown) => { const s = typeof t === 'string' ? t.trim().slice(0, 80) : ''; return s ? `%${s.replace(/[[%_]/g, (c) => `[${c}]`)}%` : null; };
export const isUnique = (e: any) => e?.code === 'P2002' || /\b(2601|2627)\b/.test(`${e?.meta?.code ?? ''} ${e?.message ?? ''}`);
export function clean(v: unknown, multiline: boolean): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim();
  return multiline ? s : s.replace(/\n/g, ' ');
}
export function requiredText(v: unknown, max: number, label: string, multiline = true) {
  const s = clean(v, multiline);
  if (!s) throw badRequest(`${label} is required.`);
  if (s.length > max) throw badRequest(`${label} can be at most ${max} characters.`);
  return s;
}

// ---- Access -------------------------------------------------------------------------------------------------------------
export interface ChatMe { id: number; name: string }
export interface Member { id: number; publicId: string; type: 'DIRECT' | 'GROUP'; role: 'ADMIN' | 'MEMBER'; visibleFrom: number; name: string | null }

/** Chat is given per person (MST_ChatAccess, Settings > People). `u` is MST_User. */
export const HAS_CHAT = Prisma.raw('EXISTS (SELECT 1 FROM MST_ChatAccess ca WHERE ca.userId = u.id)');
/** Confidential accounts: nobody can find or add them in chat; if they have chat and write to someone, that person sees who it is. */
export const hiddenIds = async () => (await hiddenUsers()).map((h) => h.id);
export async function loadMe(userId: number): Promise<ChatMe | null> {
  return (await one<ChatMe>(S`SELECT u.id, u.name FROM MST_User u WHERE u.id = ${userId} AND u.isActive = 1 AND ${HAS_CHAT}`)) ?? null;
}
export async function requireMe(userId: number) {
  if (!config.chatEnabled) throw new HttpError(403, 'FEATURE_DISABLED', 'Chat is switched off by your administrator.');
  const me = await loadMe(userId);
  if (!me) throw new HttpError(403, 'FORBIDDEN', 'You do not have access to chat. Ask your administrator.');
  return me;
}
export async function member(conversationId: unknown, userId: number, db: Db = prisma): Promise<Member> {
  const cid = uuidOr404(conversationId);
  const m = await one<Member>(S`SELECT c.id, ${uid('c.publicId')} publicId, c.type, p.role, p.visibleFrom, c.name FROM TRN_ChatConversation c
    JOIN TRN_ChatParticipant p ON p.conversationId = c.id WHERE c.publicId = ${cid} AND p.userId = ${userId} AND p.leftAt IS NULL`, db);
  if (!m) throw notFound('Conversation not found');
  return m;
}
export const memberIds = async (conversationId: number, db: Db = prisma) =>
  (await rows<{ userId: number }>(S`SELECT userId FROM TRN_ChatParticipant WHERE conversationId = ${conversationId} AND leftAt IS NULL`, db)).map((r) => r.userId);
export async function activeUsers(ids: number[]) {
  const hidden = await hiddenIds();
  const found = ids.length ? await rows<{ id: number; name: string }>(S`SELECT u.id, u.name FROM MST_User u WHERE u.isActive = 1 AND ${HAS_CHAT} AND u.id IN (${list(ids)}) ORDER BY u.name`) : [];
  const ok = found.filter((u) => !hidden.includes(u.id));
  if (!ok.length || ok.length !== ids.length) throw notFound('One or more employees were not found');
  return ok;
}

// ---- Presence -----------------------------------------------------------------------------------------------------------
type Pref = { userId: number; availability: string; showLastSeen: boolean; lastSeenAt: Date | null };
export type Presence = { state: string; lastSeenUtc: Date | null };
export const inCall = async (ids: number[], db: Db = prisma) => new Set(!ids.length ? [] : (await rows<{ userId: number }>(S`SELECT DISTINCT p.userId FROM TRN_ChatCallParticipant p
  JOIN TRN_ChatCall c ON c.id = p.callId AND c.status IN ('RINGING','ACTIVE') WHERE p.userId IN (${list(ids)}) AND p.state = 'ACCEPTED' AND p.leftAt IS NULL`, db)).map((r) => r.userId));
export async function presenceOf(ids: number[], viewer: number): Promise<Map<number, Presence>> {
  const out = new Map<number, Presence>();
  const all = [...new Set(ids)];
  if (!all.length) return out;
  const prefs = new Map((await rows<Pref>(S`SELECT userId, availability, showLastSeen, lastSeenAt FROM MST_ChatUserPreference WHERE userId IN (${list([...all, viewer])})`)).map((p) => [p.userId, p]));
  const viewerShows = prefs.get(viewer)?.showLastSeen ?? true;
  const calls = await inCall(all.filter(isOnline));
  for (const id of all) {
    const p = prefs.get(id);
    if (p?.availability === 'APPEAR_OFFLINE' && id !== viewer) out.set(id, { state: 'OFFLINE', lastSeenUtc: null });
    else if (isOnline(id)) out.set(id, { state: calls.has(id) ? 'IN_CALL' : p?.availability ?? 'AVAILABLE', lastSeenUtc: null });
    else out.set(id, { state: 'OFFLINE', lastSeenUtc: viewerShows && (p?.showLastSeen ?? true) ? p?.lastSeenAt ?? null : null });
  }
  return out;
}
/** Tells everyone who shares a conversation with these people. The push carries last seen only if the person allows it. */
export async function announcePresence(ids: number[]) {
  for (const id of new Set(ids)) {
    const contacts = (await rows<{ userId: number }>(S`SELECT DISTINCT o.userId FROM TRN_ChatParticipant p JOIN TRN_ChatParticipant o ON o.conversationId = p.conversationId AND o.leftAt IS NULL AND o.userId <> p.userId
      WHERE p.userId = ${id} AND p.leftAt IS NULL`)).map((r) => r.userId).filter(isOnline);
    if (contacts.length) push(contacts, 'presence', { userId: String(id), ...(await presenceOf([id], 0)).get(id) });
  }
}
export const touchLastSeen = async (ids: number[]) => {
  for (const id of ids) {
    if (!(await exec(S`UPDATE MST_ChatUserPreference SET lastSeenAt = SYSUTCDATETIME() WHERE userId = ${id}`)))
      await exec(S`INSERT MST_ChatUserPreference (userId, lastSeenAt) VALUES (${id}, SYSUTCDATETIME())`).catch((e) => { if (!isUnique(e)) throw e; });
  }
};

// ---- Bell (existing TRN_Notification: chat entries use type COMMENT and carry their link in dedupeKey) -------------------
let bellSeq = 0;
export async function bell(ids: number[], title: string, body: string, link: string, kind: string) {
  const to = [...new Set(ids)];
  if (!to.length) return;
  // emailedAt is set: chat alerts never go out by e-mail.
  await prisma.notification.createMany({ data: to.map((userId) => ({ userId, type: 'COMMENT', title: title.slice(0, 200), body: body.slice(0, 300), dedupeKey: `chat:${link}#${Date.now()}-${++bellSeq}`, emailedAt: new Date() })) });
  push(to, 'notification.new', { type: kind, title });
}

// ---- Messages -----------------------------------------------------------------------------------------------------------
export const CATEGORY: Record<string, string> = { png: 'IMAGE', jpg: 'IMAGE', jpeg: 'IMAGE', gif: 'IMAGE', webp: 'IMAGE', pdf: 'PDF', doc: 'WORD', docx: 'WORD', xls: 'EXCEL', xlsx: 'EXCEL', ppt: 'POWERPOINT', pptx: 'POWERPOINT', txt: 'TEXT', csv: 'CSV', zip: 'ZIP' };
export const isInline = (ext: string) => CATEGORY[ext] === 'IMAGE' || ext === 'pdf';

export interface MessageDto {
  id: string; seq: number; conversationId: string; clientMessageId: string | null; kind: string; body: string | null; createdUtc: Date; editedUtc: Date | null; deleted: boolean; forwarded: boolean;
  senderId: string | null; senderName: string | null; replyTo: unknown; file: unknown; reactions: { emoji: string; userIds: string[]; names: string[] }[];
  saved: boolean; pinned: boolean; mentions: { id: string; name: string }[]; mentionAll: boolean; mentionsMe: boolean;
}
type MsgRow = {
  id: number; publicId: string; conv: string; client: string | null; kind: string; body: string | null; createdAt: Date; editedAt: Date | null; deletedAt: Date | null; isForwarded: boolean; senderId: number | null; senderName: string | null;
  rId: number | null; rPublic: string | null; rKind: string; rBody: string | null; rDeleted: Date | null; rSender: string | null; rFile: string | null;
  fPublic: string | null; fName: string; fSize: number; fExt: string; fStatus: string; fDeleted: Date | null;
};
/** Messages by internal id, oldest first. `visibleFrom`: replies to messages from before the viewer joined are hidden. */
export async function loadMessages(ids: number[], viewer = 0, visibleFrom = 0, db: Db = prisma): Promise<MessageDto[]> {
  if (!ids.length) return [];
  const idl = list(ids);
  const ms = await rows<MsgRow>(S`SELECT m.id, ${uid('m.publicId')} publicId, ${uid('c.publicId')} conv, ${uid('m.clientMessageId')} client, m.kind, m.body, m.createdAt, m.editedAt, m.deletedAt, m.isForwarded, m.senderId, su.name senderName,
      r.id rId, ${uid('r.publicId')} rPublic, r.kind rKind, LEFT(r.body, 160) rBody, r.deletedAt rDeleted, ru.name rSender, rf.originalName rFile,
      ${uid('f.publicId')} fPublic, f.originalName fName, f.size fSize, f.extension fExt, f.scanStatus fStatus, f.deletedAt fDeleted
    FROM TRN_ChatMessage m JOIN TRN_ChatConversation c ON c.id = m.conversationId LEFT JOIN MST_User su ON su.id = m.senderId
    LEFT JOIN TRN_ChatMessage r ON r.id = m.replyToId LEFT JOIN MST_User ru ON ru.id = r.senderId LEFT JOIN TRN_ChatFile rf ON rf.messageId = r.id
    LEFT JOIN TRN_ChatFile f ON f.messageId = m.id WHERE m.id IN (${idl}) ORDER BY m.id`, db);
  const rx = await rows<{ messageId: number; emoji: string; userId: number; name: string }>(S`SELECT x.messageId, x.emoji, x.userId, u.name FROM TRN_ChatReaction x JOIN MST_User u ON u.id = x.userId WHERE x.messageId IN (${idl}) ORDER BY x.createdAt`, db);
  const men = await rows<{ messageId: number; userId: number | null; name: string | null }>(S`SELECT x.messageId, x.userId, u.name FROM TRN_ChatMention x LEFT JOIN MST_User u ON u.id = x.userId WHERE x.messageId IN (${idl}) ORDER BY x.id`, db);
  const pinned = new Set((await rows<{ messageId: number }>(S`SELECT messageId FROM TRN_ChatPinned WHERE messageId IN (${idl})`, db)).map((r) => r.messageId));
  const saved = new Set(viewer ? (await rows<{ messageId: number }>(S`SELECT messageId FROM TRN_ChatSaved WHERE userId = ${viewer} AND messageId IN (${idl})`, db)).map((r) => r.messageId) : []);
  return ms.map((m) => {
    const deleted = !!m.deletedAt;
    const mine = deleted ? [] : men.filter((x) => x.messageId === m.id);
    const reactions: MessageDto['reactions'] = [];
    if (!deleted) for (const x of rx.filter((r) => r.messageId === m.id)) {
      let g = reactions.find((r) => r.emoji === x.emoji);
      if (!g) reactions.push((g = { emoji: x.emoji, userIds: [], names: [] }));
      g.userIds.push(String(x.userId)); g.names.push(x.name);
    }
    const mentionAll = mine.some((x) => x.userId === null);
    return {
      id: m.publicId, seq: m.id, conversationId: m.conv, clientMessageId: m.client, kind: m.kind, body: deleted ? null : m.body, createdUtc: m.createdAt, editedUtc: m.editedAt, deleted, forwarded: m.isForwarded,
      senderId: m.senderId === null ? null : String(m.senderId), senderName: m.senderName,
      replyTo: m.rId && m.rId > visibleFrom ? { id: m.rPublic, seq: m.rId, kind: m.rKind, preview: m.rDeleted ? null : m.rBody, deleted: !!m.rDeleted, senderName: m.rSender, fileName: m.rDeleted ? null : m.rFile } : null,
      file: !deleted && m.fPublic ? { id: m.fPublic, name: m.fName, size: m.fSize, extension: m.fExt, category: CATEGORY[m.fExt] ?? 'OTHER', status: m.fDeleted ? 'REMOVED' : m.fStatus, inline: isInline(m.fExt) } : null,
      reactions, saved: saved.has(m.id), pinned: !deleted && pinned.has(m.id), mentions: mine.filter((x) => x.userId !== null).map((x) => ({ id: String(x.userId), name: x.name ?? '' })), mentionAll,
      mentionsMe: viewer > 0 && (mine.some((x) => x.userId === viewer) || (mentionAll && m.senderId !== viewer)),
    };
  });
}
export const loadMessage = async (id: number, viewer = 0, visibleFrom = 0) => (await loadMessages([id], viewer, visibleFrom))[0];
/** Pushes a message to the current members; the people it mentions get mentionsMe = true. */
export async function pushMessage(conversationId: number, event: string, messageId: number) {
  const dto = await loadMessage(messageId);
  // A reply can quote something older than a member's visibility: they get it without the quote.
  const parts = await rows<{ userId: number; visibleFrom: number }>(S`SELECT userId, visibleFrom FROM TRN_ChatParticipant WHERE conversationId = ${conversationId} AND leftAt IS NULL AND visibleFrom < ${messageId}`);
  const quoted = (dto.replyTo as { seq: number } | null)?.seq ?? Infinity;
  for (const p of parts) {
    const id = String(p.userId);
    push([p.userId], event, { ...dto, replyTo: quoted > p.visibleFrom ? dto.replyTo : null, mentionsMe: dto.mentions.some((m) => m.id === id) || (dto.mentionAll && dto.senderId !== id) });
  }
}

type VisibleRow = { id: number; conversationId: number; conv: string; type: string; role: string; senderId: number | null; kind: string; createdAt: Date; deletedAt: Date | null; visibleFrom: number };
/** A message the caller may see (active member, sent after they joined). */
export async function visibleMessage(messageId: unknown, userId: number) {
  const mid = uuidOr404(messageId, 'Message');
  const m = await one<VisibleRow>(S`SELECT m.id, m.conversationId, ${uid('c.publicId')} conv, c.type, p.role, m.senderId, m.kind, m.createdAt, m.deletedAt, p.visibleFrom FROM TRN_ChatMessage m
    JOIN TRN_ChatConversation c ON c.id = m.conversationId JOIN TRN_ChatParticipant p ON p.conversationId = m.conversationId AND p.userId = ${userId} AND p.leftAt IS NULL
    WHERE m.publicId = ${mid} AND m.id > p.visibleFrom`);
  if (!m || m.deletedAt) throw notFound('Message not found');
  return m;
}
export async function systemMessage(tx: Db, conversationId: number, text: string) {
  const { id } = (await one<{ id: number }>(S`INSERT TRN_ChatMessage (conversationId, kind, body) OUTPUT inserted.id VALUES (${conversationId}, 'SYSTEM', ${text.slice(0, LIMITS.bodyMax)})`, tx))!;
  await exec(S`UPDATE TRN_ChatConversation SET lastMessageId = ${id}, lastMessageAt = SYSUTCDATETIME() WHERE id = ${conversationId}`, tx);
  return id;
}

interface NewMessage { kind: 'TEXT' | 'FILE'; body: string | null; clientId?: string | null; replyToId?: unknown; forwarded?: boolean; mentionIds?: number[]; mentionAll?: boolean; extra?: (tx: Db, messageId: number) => Promise<unknown> }
/** Saves and pushes a message. A repeated clientMessageId returns the message already saved, so retries never duplicate. */
export async function insertMessage(me: ChatMe, m: Member, n: NewMessage): Promise<{ id: number; created: boolean }> {
  const existing = async () => (n.clientId ? await one<{ id: number }>(S`SELECT id FROM TRN_ChatMessage WHERE senderId = ${me.id} AND clientMessageId = ${n.clientId}`) : undefined);
  const dup = await existing();
  if (dup) return { id: dup.id, created: false };
  if (m.type === 'DIRECT' && !(await one(S`SELECT u.id FROM TRN_ChatParticipant p JOIN MST_User u ON u.id = p.userId WHERE p.conversationId = ${m.id} AND p.userId <> ${me.id} AND u.isActive = 1 AND ${HAS_CHAT}`)))
    throw conflict('This colleague no longer has chat, so messages cannot be sent to them.');
  let replyTo: number | null = null;
  if (n.replyToId) {
    const r = await one<{ id: number }>(S`SELECT id FROM TRN_ChatMessage WHERE publicId = ${uuidOr404(n.replyToId, 'Message')} AND conversationId = ${m.id} AND id > ${m.visibleFrom} AND kind <> 'SYSTEM'`);
    if (!r) throw notFound('The message you are replying to was not found');
    replyTo = r.id;
  }
  const members = await memberIds(m.id);
  if (n.mentionAll && !(m.type === 'GROUP' && m.role === 'ADMIN')) throw new HttpError(403, 'MENTION_ALL_NOT_ALLOWED', 'Only group admins can mention everyone, and only in a group.');
  const mentioned = (n.mentionIds ?? []).filter((u) => u !== me.id && members.includes(u)).slice(0, LIMITS.maxMentions);
  let id: number;
  try {
    id = await inTx(async (tx) => {
      const mid = (await one<{ id: number }>(S`INSERT TRN_ChatMessage (conversationId, senderId, clientMessageId, kind, body, replyToId, isForwarded) OUTPUT inserted.id
        VALUES (${m.id}, ${me.id}, ${orNull(n.clientId)}, ${n.kind}, ${orNull(n.body)}, ${orNull(replyTo)}, ${n.forwarded ? 1 : 0})`, tx))!.id;
      await n.extra?.(tx, mid);
      for (const u of mentioned) await exec(S`INSERT TRN_ChatMention (messageId, userId) VALUES (${mid}, ${u})`, tx);
      if (n.mentionAll) await exec(S`INSERT TRN_ChatMention (messageId, userId) VALUES (${mid}, NULL)`, tx);
      await exec(S`UPDATE TRN_ChatConversation SET lastMessageId = ${mid}, lastMessageAt = SYSUTCDATETIME() WHERE id = ${m.id} AND (lastMessageId IS NULL OR lastMessageId < ${mid})`, tx);
      await exec(S`UPDATE TRN_ChatParticipant SET lastRead = ${mid}, lastDelivered = ${mid}, markedUnread = 0 WHERE conversationId = ${m.id} AND userId = ${me.id} AND lastRead < ${mid}`, tx);
      return mid;
    });
  } catch (e) {
    const again = isUnique(e) ? await existing() : undefined;
    if (again) return { id: again.id, created: false };
    throw e;
  }
  await pushMessage(m.id, 'message.new', id);
  const to = n.mentionAll ? members.filter((u) => u !== me.id) : mentioned;
  await bell(to, `${me.name} mentioned you in ${m.type === 'GROUP' ? m.name : 'a direct chat'}`, (n.body ?? '').replace(/\s+/g, ' '), `/chat?c=${m.publicId}&seq=${id}`, 'CHAT_MENTION');
  return { id, created: true };
}

// ---- Conversations as one person sees them ------------------------------------------------------------------------------
type ConvRow = {
  id: number; publicId: string; type: string; name: string | null; description: string | null; imageId: string | null; createdAt: Date; role: string; isPinned: boolean; mutedUntil: Date | null; isArchived: boolean; markedUnread: boolean; lastRead: number;
  lId: string | null; lSeq: number; lKind: string; lBody: string | null; lDeleted: Date | null; lAt: Date; lSender: number | null; lSenderName: string | null; lFile: string | null; unread: number; mentionsUnread: number; memberCount: number;
  oId: number | null; oName: string; oCode: string | null; oDept: string | null; oDesig: string | null; oActive: boolean;
};
export async function conversationsFor(me: number, conversationId?: number) {
  const cs = await rows<ConvRow>(S`SELECT TOP (500) c.id, ${uid('c.publicId')} publicId, c.type, c.name, c.description, ${uid('img.publicId')} imageId, c.createdAt, p.role, p.isPinned, p.mutedUntil, p.isArchived, p.markedUnread, p.lastRead,
      ${uid('l.publicId')} lId, l.id lSeq, l.kind lKind, LEFT(l.body, 160) lBody, l.deletedAt lDeleted, l.createdAt lAt, l.senderId lSender, lu.name lSenderName, lf.originalName lFile,
      (SELECT COUNT(*) FROM (SELECT TOP (100) 1 x FROM TRN_ChatMessage m WHERE m.conversationId = c.id AND m.id > p.lastRead AND m.id > p.visibleFrom AND m.kind <> 'SYSTEM' AND m.senderId <> ${me} AND m.deletedAt IS NULL) t) unread,
      (SELECT COUNT(DISTINCT m.id) FROM TRN_ChatMessage m JOIN TRN_ChatMention mm ON mm.messageId = m.id AND (mm.userId = ${me} OR mm.userId IS NULL)
        WHERE m.conversationId = c.id AND m.id > p.lastRead AND m.id > p.visibleFrom AND m.senderId <> ${me} AND m.deletedAt IS NULL) mentionsUnread,
      (SELECT COUNT(*) FROM TRN_ChatParticipant x WHERE x.conversationId = c.id AND x.leftAt IS NULL) memberCount,
      o.id oId, o.name oName, o.employeeCode oCode, d.name oDept, o.designation oDesig, CAST(CASE WHEN o.isActive = 1 AND EXISTS (SELECT 1 FROM MST_ChatAccess ca WHERE ca.userId = o.id) THEN 1 ELSE 0 END AS BIT) oActive
    FROM TRN_ChatParticipant p JOIN TRN_ChatConversation c ON c.id = p.conversationId
    LEFT JOIN TRN_ChatMessage l ON l.id = c.lastMessageId AND l.id > p.visibleFrom LEFT JOIN MST_User lu ON lu.id = l.senderId LEFT JOIN TRN_ChatFile lf ON lf.messageId = l.id
    LEFT JOIN TRN_ChatFile img ON img.id = c.imageFileId AND img.deletedAt IS NULL AND img.scanStatus = 'CLEAN'
    LEFT JOIN TRN_ChatParticipant op ON c.type = 'DIRECT' AND op.conversationId = c.id AND op.userId <> ${me} LEFT JOIN MST_User o ON o.id = op.userId LEFT JOIN MST_Department d ON d.id = o.departmentId
    WHERE p.userId = ${me} AND p.leftAt IS NULL ${conversationId ? S`AND c.id = ${conversationId}` : S`AND (c.type = 'GROUP' OR c.lastMessageId IS NOT NULL)`}
    ORDER BY p.isPinned DESC, COALESCE(c.lastMessageAt, c.createdAt) DESC`);
  const presence = await presenceOf(cs.flatMap((r) => (r.oId ? [r.oId] : [])), me);
  const now = Date.now();
  return cs.map((r) => {
    const muted = !!r.mutedUntil && r.mutedUntil.getTime() > now;
    return {
      id: r.publicId, type: r.type, name: r.type === 'GROUP' ? r.name : r.oName, description: r.description, imageId: r.imageId, createdUtc: r.createdAt, role: r.role, pinned: r.isPinned, muted, mutedUntilUtc: muted ? r.mutedUntil : null,
      archived: r.isArchived, markedUnread: r.markedUnread, unread: r.unread, mentionsUnread: r.mentionsUnread, readSeq: r.lastRead, memberCount: r.memberCount,
      other: r.oId ? { id: String(r.oId), name: r.oName, code: r.oCode, department: r.oDept, designation: r.oDesig, presence: presence.get(r.oId) ?? null } : null, otherActive: r.type === 'GROUP' || !!r.oActive,
      lastMessage: r.lId ? { id: r.lId, seq: r.lSeq, kind: r.lKind, preview: r.lDeleted ? null : r.lKind === 'FILE' ? r.lBody ?? r.lFile : r.lBody, fileName: r.lDeleted ? null : r.lFile, deleted: !!r.lDeleted, createdUtc: r.lAt, senderId: r.lSender === null ? null : String(r.lSender), senderName: r.lSenderName } : null,
    };
  });
}
export const conversationFor = async (me: number, id: number) => (await conversationsFor(me, id))[0];
export async function pushConversation(conversationId: number, ids: number[], event = 'conversation.updated') {
  for (const u of new Set(ids)) if (isOnline(u)) { const dto = await conversationFor(u, conversationId); if (dto) push([u], event, dto); }
}
