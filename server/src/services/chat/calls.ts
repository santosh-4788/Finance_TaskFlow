/**
 * Audio and video calls in Chat, on the self-hosted LiveKit server. Each call is its own private room; people get a short-lived
 * token for that room only, after the server has checked they were invited. Calls are never recorded: only who / when / how long is kept.
 * Without LIVEKIT_* settings calls are off and the rest of chat works normally.
 */
import crypto from 'crypto';
import { audit } from '../../lib/audit';
import { config } from '../../lib/config';
import { prisma, type Db } from '../../lib/db';
import { conflict, forbidden, HttpError, notFound } from '../../lib/errors';
import { activeUsers, announcePresence, bell, exec, HAS_CHAT, inCall, inTx, isUuid, like, LIMITS, list, member, memberIds, none, one, pushMessage, rows, S, systemMessage, userIds, uuidOr404, type ChatMe } from './core';
import { push } from './hub';

export const callsOn = () => !!(config.LIVEKIT_API_KEY && config.LIVEKIT_API_SECRET && config.LIVEKIT_PUBLIC_URL);
const identity = (userId: number) => `call-u-${userId}`;

// ---- LiveKit ------------------------------------------------------------------------------------------------------------
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
function sign(claims: object, ttlSeconds: number) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ iss: config.LIVEKIT_API_KEY, nbf: now - 10, exp: now + ttlSeconds, ...claims }))}`;
  return `${head}.${b64(crypto.createHmac('sha256', config.LIVEKIT_API_SECRET).update(head).digest())}`;
}
async function livekit<T>(method: string, room: string, body: object): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`${config.LIVEKIT_URL.replace(/\/$/, '')}/twirp/livekit.RoomService/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(8000), body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign({ video: { room, roomCreate: true, roomAdmin: true, roomList: true } }, 120)}` },
    });
  } catch { throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'The call service is not reachable right now. Please try again in a moment.'); }
  if (res.status === 404) return null;
  if (!res.ok) { console.error('[chat] LiveKit', method, res.status); throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'The call service rejected the request.'); }
  return (await res.json()) as T;
}
const quiet = (p: Promise<unknown>) => p.catch(() => { /* room already gone, or service down: the worker settles the call */ });
const TOKEN_MINUTES = 10;
const connection = (c: CallRow, me: ChatMe) => ({
  url: config.LIVEKIT_PUBLIC_URL, identity: identity(me.id), expiresUtc: new Date(Date.now() + TOKEN_MINUTES * 60_000),
  token: sign({ sub: identity(me.id), jti: identity(me.id), name: me.name, metadata: JSON.stringify({ type: 'CALL', userId: String(me.id) }), video: { room: c.roomName, roomJoin: true, canSubscribe: true, canPublish: true, canPublishData: false, canPublishSources: ['camera', 'microphone'], canUpdateOwnMetadata: false } }, TOKEN_MINUTES * 60),
});

// ---- Data ---------------------------------------------------------------------------------------------------------------
type CallRow = { id: number; publicId: string; conversationId: number; conv: string; convName: string | null; convType: string; type: string; media: string; startedById: number; roomName: string; status: string; createdAt: Date; answeredAt: Date | null; endedAt: Date | null; endReason: string | null };
type PartRow = { userId: number; name: string; code: string | null; state: string; invitedAt: Date; answeredAt: Date | null; joinedAt: Date | null; lastConnectedAt: Date | null; leftAt: Date | null };
/** Who has the call on a screen right now (their browser said so): the caller sees "Ringing", until then "Calling". In memory, like the connections. */
const reached = new Map<number, Set<number>>();
const open = (c: { status: string }) => c.status === 'RINGING' || c.status === 'ACTIVE';
const loadCall = async (id: number, db: Db = prisma) => (await one<CallRow>(S`SELECT c.id, LOWER(CONVERT(CHAR(36), c.publicId)) publicId, c.conversationId, LOWER(CONVERT(CHAR(36), v.publicId)) conv, v.name convName, v.type convType, c.type, c.media, c.startedById, c.roomName, c.status, c.createdAt, c.answeredAt, c.endedAt, c.endReason
  FROM TRN_ChatCall c JOIN TRN_ChatConversation v ON v.id = c.conversationId WHERE c.id = ${id}`, db))!;
const loadParts = (id: number, db: Db = prisma) => rows<PartRow>(S`SELECT p.userId, u.name, u.employeeCode code, p.state, p.invitedAt, p.answeredAt, p.joinedAt, p.lastConnectedAt, p.leftAt FROM TRN_ChatCallParticipant p JOIN MST_User u ON u.id = p.userId WHERE p.callId = ${id} ORDER BY p.invitedAt, u.name`, db);
const toDto = (c: CallRow, parts: PartRow[]) => {
  const by = parts.find((p) => p.userId === c.startedById);
  return {
    id: c.publicId, type: c.type, media: c.media, status: c.status, conversationId: c.conv, conversationType: c.convType, title: c.type === 'GROUP' || c.convType === 'GROUP' ? c.convName ?? 'Group call' : null,
    startedBy: by ? { id: String(by.userId), name: by.name, code: by.code } : null, createdUtc: c.createdAt, answeredUtc: c.answeredAt, endedUtc: c.endedAt, endReason: c.endReason, serverUtc: new Date(),
    participants: parts.map((p) => ({ id: String(p.userId), name: p.name, code: p.code, state: p.state, ringing: p.state === 'RINGING' && !!reached.get(c.id)?.has(p.userId), invitedUtc: p.invitedAt, answeredUtc: p.answeredAt, leftUtc: p.leftAt, connected: p.state === 'ACCEPTED' && !!p.lastConnectedAt && Date.now() - p.lastConnectedAt.getTime() < 20_000 })),
  };
};
const dtoOf = async (id: number) => toDto(await loadCall(id), await loadParts(id));
async function pushCall(id: number, event = 'call.updated') { const parts = await loadParts(id); push(parts.map((p) => p.userId), event, toDto(await loadCall(id), parts)); }
function needCalls() { if (!callsOn()) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'Calls are not set up on this server yet.'); }
async function mine(callId: unknown, me: ChatMe) {
  const r = await one<{ id: number; state: string; status: string; startedById: number; type: string }>(S`SELECT c.id, p.state, c.status, c.startedById, c.type FROM TRN_ChatCall c JOIN TRN_ChatCallParticipant p ON p.callId = c.id AND p.userId = ${me.id} WHERE c.publicId = ${uuidOr404(callId, 'Call')}`);
  if (!r) throw notFound('Call not found');
  return r;
}
const kindOf = (c: CallRow) => `${c.type === 'GROUP' ? 'Group ' : ''}${c.media === 'VIDEO' ? 'video call' : 'audio call'}`.replace(/^./, (x) => x.toUpperCase());
const missedBell = async (c: CallRow, ids: number[], from: string) =>
  bell(ids, `Missed ${c.media === 'VIDEO' ? 'video ' : ''}call from ${from}`, 'Open the chat to call back.', `/chat?c=${c.conv}`, 'MISSED_CALL');

// ---- Lifecycle ----------------------------------------------------------------------------------------------------------
const duration = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} h ${m} min` : m ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`; };
export async function finish(id: number, reason: string) {
  const done = await inTx(async (tx) => {
    const c = await loadCall(id, tx);
    const status = c.answeredAt ? 'ENDED' : reason === 'DECLINED' ? 'DECLINED' : 'MISSED';
    // Only one caller wins this update, so the chat line and the alerts are written once.
    if (!(await exec(S`UPDATE TRN_ChatCall SET status = ${status}, endedAt = SYSUTCDATETIME(), endReason = ${reason} WHERE id = ${id} AND status IN ('RINGING','ACTIVE')`, tx))) return null;
    const missed = await rows<{ userId: number }>(S`UPDATE TRN_ChatCallParticipant SET state = 'MISSED' OUTPUT inserted.userId WHERE callId = ${id} AND state = 'RINGING'`, tx);
    await exec(S`UPDATE TRN_ChatCallParticipant SET state = 'LEFT', leftAt = SYSUTCDATETIME() WHERE callId = ${id} AND state = 'ACCEPTED' AND leftAt IS NULL`, tx);
    const from = (await one<{ name: string }>(S`SELECT name FROM MST_User WHERE id = ${c.startedById}`, tx))!.name;
    const icon = c.media === 'VIDEO' ? '📹' : '📞';
    const line = status === 'ENDED' ? `${icon} ${kindOf(c)} · ${duration(Date.now() - c.answeredAt!.getTime())}` : status === 'DECLINED' ? `${icon} ${kindOf(c)} from ${from} declined`
      : reason === 'BUSY' ? `${icon} ${kindOf(c)} from ${from} not answered (busy)` : `${icon} Missed ${kindOf(c).toLowerCase()} from ${from}`;
    const messageId = await systemMessage(tx, c.conversationId, line);
    await audit(tx, null, 'chat.call_ended', 'ChatCall', c.publicId, { status, reason });
    return { c, missed: missed.map((m) => m.userId), from, messageId };
  });
  if (!done) return;
  reached.delete(id);
  await missedBell(done.c, done.missed, done.from);
  await pushMessage(done.c.conversationId, 'message.new', done.messageId);
  // Before the room closes, so browsers learn why the call ended.
  await pushCall(id, 'call.ended');
  await quiet(livekit('DeleteRoom', done.c.roomName, { room: done.c.roomName }));
  await announcePresence((await loadParts(id)).map((p) => p.userId));
}
/** After any change: a ringing call nobody can still answer, or a call with one person left, ends. */
async function settle(id: number) {
  const c = await loadCall(id);
  if (!open(c)) return;
  const parts = await loadParts(id);
  const ringing = parts.some((p) => p.state === 'RINGING');
  const accepted = parts.filter((p) => p.state === 'ACCEPTED' && !p.leftAt).length;
  if (ringing && accepted > 0) return;
  if (accepted > 1) return;
  if (c.status === 'ACTIVE') return finish(id, 'EVERYONE_LEFT');
  const others = parts.filter((p) => p.userId !== c.startedById);
  return finish(id, !accepted ? 'CANCELLED_BY_CALLER' : others.every((p) => p.state === 'BUSY') ? 'BUSY' : others.some((p) => p.state === 'DECLINED') && others.every((p) => ['DECLINED', 'BUSY'].includes(p.state)) ? 'DECLINED' : 'NO_ANSWER');
}
async function markLeft(id: number, userId: number) {
  await exec(S`UPDATE TRN_ChatCallParticipant SET state = 'LEFT', leftAt = SYSUTCDATETIME() WHERE callId = ${id} AND userId = ${userId} AND state = 'ACCEPTED'`);
  const { roomName } = await loadCall(id);
  await quiet(livekit('RemoveParticipant', roomName, { room: roomName, identity: identity(userId) }));
}

// ---- Actions ------------------------------------------------------------------------------------------------------------
/** One start / answer at a time per person, so nobody can end up in two calls. */
const locks = new Map<number, Promise<unknown>>();
async function perUser<T>(id: number, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(id, run);
  try { return await run; } finally { if (locks.get(id) === run) locks.delete(id); }
}
export const start = (me: ChatMe, conversationId: unknown, video: boolean) => perUser(me.id, async () => {
  needCalls();
  const m = await member(conversationId, me.id);
  if ((await inCall([me.id])).size) throw conflict('You are already in a call. Leave it first.');
  const people = (await rows<{ id: number }>(S`SELECT u.id FROM TRN_ChatParticipant p JOIN MST_User u ON u.id = p.userId AND u.isActive = 1 WHERE p.conversationId = ${m.id} AND p.leftAt IS NULL AND p.userId <> ${me.id} AND ${HAS_CHAT}`)).map((r) => r.id);
  if (!people.length) throw conflict(m.type === 'GROUP' ? 'There is nobody else in this group to call.' : 'This colleague no longer has chat, so they cannot be called.');
  const busy = await inCall(people);
  const room = `onetask_call_${crypto.randomBytes(12).toString('hex')}`;
  await livekit('CreateRoom', room, { name: room, empty_timeout: 600, departure_timeout: 20, max_participants: LIMITS.maxCallParticipants });
  const id = await inTx(async (tx) => {
    const callId = (await one<{ id: number }>(S`INSERT TRN_ChatCall (conversationId, type, media, startedById, roomName) OUTPUT inserted.id VALUES (${m.id}, ${m.type}, ${video ? 'VIDEO' : 'AUDIO'}, ${me.id}, ${room})`, tx))!.id;
    await exec(S`INSERT TRN_ChatCallParticipant (callId, userId, state, answeredAt) VALUES (${callId}, ${me.id}, 'ACCEPTED', SYSUTCDATETIME())`, tx);
    for (const u of people) await exec(S`INSERT TRN_ChatCallParticipant (callId, userId, state) VALUES (${callId}, ${u}, ${busy.has(u) ? 'BUSY' : 'RINGING'})`, tx);
    await audit(tx, me.id, 'chat.call_started', 'ChatCall', callId, { media: video ? 'VIDEO' : 'AUDIO', invited: people.length });
    return callId;
  });
  await missedBell(await loadCall(id), [...busy], me.name);
  await settle(id);
  const call = await loadCall(id), dto = await dtoOf(id);
  if (open(call)) push(people.filter((u) => !busy.has(u)), 'call.incoming', dto);
  push([me.id], 'call.updated', dto);
  await announcePresence([me.id]);
  return { call: dto, connection: open(call) ? connection(call, me) : null };
});
const withConnection = async (id: number, me: ChatMe) => ({ call: await dtoOf(id), connection: connection(await loadCall(id), me) });
export const accept = (me: ChatMe, callId: unknown) => perUser(me.id, async () => {
  needCalls();
  const x = await mine(callId, me);
  if (!open(x)) throw conflict('This call has ended.');
  if (x.state === 'ACCEPTED') return withConnection(x.id, me);
  if (x.state !== 'RINGING' && x.status !== 'ACTIVE') throw conflict('You cannot join this call.');
  if ((await inCall([me.id])).size) throw conflict('You are already in another call. Leave it first.');
  await inTx(async (tx) => {
    // Lock the call row: it must still be open, and the size limit must hold, when several people answer together.
    const c = (await one<{ status: string }>(S`SELECT status FROM TRN_ChatCall WITH (UPDLOCK, HOLDLOCK) WHERE id = ${x.id}`, tx))!;
    if (!open(c)) throw conflict('This call has ended.');
    const { n } = (await one<{ n: number }>(S`SELECT COUNT(*) n FROM TRN_ChatCallParticipant WHERE callId = ${x.id} AND state = 'ACCEPTED' AND leftAt IS NULL`, tx))!;
    if (n >= LIMITS.maxCallParticipants) throw conflict(`This call is full (${LIMITS.maxCallParticipants} people).`);
    await exec(S`UPDATE TRN_ChatCallParticipant SET state = 'ACCEPTED', answeredAt = SYSUTCDATETIME(), leftAt = NULL, joinedAt = NULL, lastConnectedAt = NULL WHERE callId = ${x.id} AND userId = ${me.id}`, tx);
    await exec(S`UPDATE TRN_ChatCall SET status = 'ACTIVE', answeredAt = COALESCE(answeredAt, SYSUTCDATETIME()) WHERE id = ${x.id}`, tx);
  });
  await pushCall(x.id);
  await announcePresence([me.id]);
  return withConnection(x.id, me);
});
export async function decline(me: ChatMe, callId: unknown) {
  const x = await mine(callId, me);
  if (!(await exec(S`UPDATE TRN_ChatCallParticipant SET state = 'DECLINED', answeredAt = SYSUTCDATETIME() WHERE callId = ${x.id} AND userId = ${me.id} AND state = 'RINGING'`))) return;
  await settle(x.id);
  await pushCall(x.id);
}
export async function leave(me: ChatMe, callId: unknown) {
  const x = await mine(callId, me);
  if (x.state !== 'ACCEPTED') return;
  await markLeft(x.id, me.id);
  await settle(x.id);
  await pushCall(x.id);
  await announcePresence([me.id]);
}
export async function end(me: ChatMe, callId: unknown) {
  const x = await mine(callId, me);
  if (!open(x)) return;
  if (x.type === 'GROUP' && x.startedById !== me.id) throw forbidden('Only the person who started the group call can end it for everyone. Use Leave instead.');
  await finish(x.id, x.status === 'RINGING' ? (x.startedById === me.id ? 'CANCELLED_BY_CALLER' : 'DECLINED') : 'ENDED_BY_USER');
}
export async function invite(me: ChatMe, callId: unknown, ids: unknown) {
  needCalls();
  const x = await mine(callId, me);
  if (x.state !== 'ACCEPTED' || !open(x)) throw conflict('Join the call before adding people.');
  const users = (await activeUsers(userIds(ids, 20))).map((u) => u.id);
  const current = (await loadParts(x.id)).filter((p) => ['ACCEPTED', 'RINGING'].includes(p.state)).map((p) => p.userId);
  const adding = users.filter((u) => !current.includes(u));
  if (!adding.length) throw conflict('They are already in the call or being called.');
  if (current.length + adding.length > LIMITS.maxCallParticipants) throw conflict(`A call can have at most ${LIMITS.maxCallParticipants} people.`);
  const busy = await inCall(adding);
  await inTx(async (tx) => {
    for (const u of adding) {
      const state = busy.has(u) ? 'BUSY' : 'RINGING';
      if (!(await exec(S`UPDATE TRN_ChatCallParticipant SET state = ${state}, invitedAt = SYSUTCDATETIME(), answeredAt = NULL, joinedAt = NULL, lastConnectedAt = NULL, leftAt = NULL WHERE callId = ${x.id} AND userId = ${u}`, tx)))
        await exec(S`INSERT TRN_ChatCallParticipant (callId, userId, state) VALUES (${x.id}, ${u}, ${state})`, tx);
    }
    await exec(S`UPDATE TRN_ChatCall SET type = 'GROUP' WHERE id = ${x.id}`, tx);
  });
  for (const u of adding) reached.get(x.id)?.delete(u);
  await missedBell(await loadCall(x.id), [...busy], me.name);
  const dto = await dtoOf(x.id);
  push(adding.filter((u) => !busy.has(u)), 'call.incoming', dto);
  await pushCall(x.id);
  return dto;
}
/** A browser of someone being called has received the call and is showing it. */
export async function ringing(userId: number, callId: string) {
  const c = await one<{ id: number }>(S`SELECT c.id FROM TRN_ChatCall c JOIN TRN_ChatCallParticipant p ON p.callId = c.id AND p.userId = ${userId} WHERE c.publicId = ${uuidOr404(callId, 'Call')} AND c.status IN ('RINGING','ACTIVE') AND p.state = 'RINGING'`);
  if (!c || reached.get(c.id)?.has(userId)) return;
  reached.set(c.id, (reached.get(c.id) ?? new Set<number>()).add(userId));
  await pushCall(c.id);
}
export async function token(me: ChatMe, callId: unknown) {
  needCalls();
  const x = await mine(callId, me);
  if (x.state !== 'ACCEPTED' || !open(x)) throw conflict('This call has ended.');
  return withConnection(x.id, me);
}
export async function current(me: ChatMe) {
  const enabled = callsOn();
  const ids = enabled ? await rows<{ id: number }>(S`SELECT c.id FROM TRN_ChatCall c JOIN TRN_ChatCallParticipant p ON p.callId = c.id AND p.userId = ${me.id} WHERE c.status IN ('RINGING','ACTIVE') AND (p.state = 'RINGING' OR (p.state = 'ACCEPTED' AND p.leftAt IS NULL)) ORDER BY c.id DESC`) : [];
  return { enabled, video: enabled, maxParticipants: LIMITS.maxCallParticipants, calls: await Promise.all(ids.map((r) => dtoOf(r.id))) };
}
export async function history(me: ChatMe, beforeId: unknown, search: unknown) {
  const term = like(search);
  const ids = await rows<{ id: number }>(S`SELECT TOP (41) c.id FROM TRN_ChatCall c JOIN TRN_ChatCallParticipant p ON p.callId = c.id AND p.userId = ${me.id} JOIN TRN_ChatConversation v ON v.id = c.conversationId WHERE 1 = 1
    ${isUuid(beforeId) ? S`AND c.id < (SELECT b.id FROM TRN_ChatCall b WHERE b.publicId = ${beforeId})` : none}
    ${term ? S`AND (v.name LIKE ${term} OR EXISTS (SELECT 1 FROM TRN_ChatCallParticipant o JOIN MST_User u ON u.id = o.userId WHERE o.callId = c.id AND o.userId <> ${me.id} AND (u.name LIKE ${term} OR u.employeeCode LIKE ${term})))` : none} ORDER BY c.id DESC`);
  const items = [];
  for (const r of ids.slice(0, 40)) items.push(await dtoOf(r.id));
  return { items, hasMore: ids.length > 40 };
}

/** Every 5 s: unanswered rings become missed; people LiveKit no longer sees have left; calls that settle are ended. */
export async function callWorker() {
  const calls = await rows<{ id: number; roomName: string; old: boolean }>(S`SELECT id, roomName, CAST(CASE WHEN createdAt < DATEADD(HOUR, -12, SYSUTCDATETIME()) THEN 1 ELSE 0 END AS BIT) old FROM TRN_ChatCall WHERE status IN ('RINGING','ACTIVE')`);
  for (const c of calls) {
    try {
      if (c.old || !callsOn()) { await finish(c.id, c.old ? 'TOO_LONG' : 'CALLS_SWITCHED_OFF'); continue; }
      const late = (await rows<{ userId: number }>(S`UPDATE TRN_ChatCallParticipant SET state = 'MISSED' OUTPUT inserted.userId WHERE callId = ${c.id} AND state = 'RINGING' AND invitedAt < DATEADD(SECOND, ${-LIMITS.ringSeconds}, SYSUTCDATETIME())`)).map((r) => r.userId);
      let changed = late.length > 0;
      if (changed) { const call = await loadCall(c.id); await missedBell(call, late, (await loadParts(c.id)).find((p) => p.userId === call.startedById)?.name ?? 'a colleague'); }
      // If LiveKit cannot be asked, nobody is assumed to have left.
      const seen = await livekit<{ participants?: { identity: string }[] }>('ListParticipants', c.roomName, { room: c.roomName }).catch(() => undefined);
      if (seen !== undefined) {
        const here = new Set((seen?.participants ?? []).map((p) => p.identity));
        for (const p of await loadParts(c.id)) {
          if (p.state !== 'ACCEPTED') continue;
          if (here.has(identity(p.userId))) {
            await exec(S`UPDATE TRN_ChatCallParticipant SET joinedAt = COALESCE(joinedAt, SYSUTCDATETIME()), lastConnectedAt = SYSUTCDATETIME() WHERE callId = ${c.id} AND userId = ${p.userId} AND state = 'ACCEPTED'`);
            changed ||= !p.joinedAt;
          } else if (Date.now() - (p.lastConnectedAt ?? p.answeredAt ?? p.invitedAt).getTime() > (p.joinedAt ? 25_000 : 60_000)) { await markLeft(c.id, p.userId); changed = true; }
        }
      }
      if (changed) { await settle(c.id); if (open(await loadCall(c.id))) await pushCall(c.id); }
    } catch (e) { console.error('[chat] call', c.id, (e as Error).message); }
  }
}
export const _test = { sign, settle, memberIds, list };
