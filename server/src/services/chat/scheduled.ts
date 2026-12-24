/** Scheduled messages: stored rows, sent by a worker through the same code path as a normal message. */
import { exec, insertMessage, loadMe, member, none, one, orNull, rows, S, uid, LIMITS } from './core';
import { push } from './hub';
import type { Prisma } from '../../lib/db';

export const TITLE = (viewer: number) => S`CASE WHEN c.type = 'GROUP' THEN c.name ELSE (SELECT TOP (1) u.name FROM TRN_ChatParticipant o JOIN MST_User u ON u.id = o.userId WHERE o.conversationId = c.id AND o.userId <> ${viewer}) END`;
export const scheduledRows = (me: number, where: Prisma.Sql, order: Prisma.Sql = S`ORDER BY x.sendAt, x.id`) =>
  rows<Record<string, unknown>>(S`SELECT TOP (200) ${uid('x.publicId')} id, ${uid('c.publicId')} conversationId, ${TITLE(me)} conversationTitle, x.body, ${uid('r.publicId')} replyToId, x.sendAt sendAtUtc, x.state,
      ${uid('s.publicId')} sentMessageId, x.sentMessageId sentSeq, x.failureReason, x.createdAt createdUtc, x.updatedAt updatedUtc
    FROM TRN_ChatScheduled x JOIN TRN_ChatConversation c ON c.id = x.conversationId LEFT JOIN TRN_ChatMessage r ON r.id = x.replyToId LEFT JOIN TRN_ChatMessage s ON s.id = x.sentMessageId
    WHERE x.senderId = ${me} ${where} ${order}`);
export async function pushScheduled(me: number, id: number) {
  const dto = (await scheduledRows(me, S`AND x.id = ${id}`))[0];
  push([me], 'scheduled.updated', dto);
  return dto;
}

type Due = { id: number; publicId: string; senderId: number; conv: string; body: string; replyToId: number | null; reply: string | null };
/** Rows are claimed first; the row's own id is the clientMessageId, so a retry after a crash cannot send twice. */
export async function scheduledWorker() {
  const ids = await rows<{ id: number }>(S`UPDATE TOP (50) TRN_ChatScheduled WITH (UPDLOCK, READPAST, ROWLOCK) SET state = 'SENDING', updatedAt = SYSUTCDATETIME() OUTPUT inserted.id
    WHERE (state = 'PENDING' AND sendAt <= SYSUTCDATETIME()) OR (state = 'SENDING' AND updatedAt < DATEADD(MINUTE, -5, SYSUTCDATETIME()))`);
  for (const { id } of ids.sort((a, b) => a.id - b.id)) {
    try {
      const x = (await one<Due>(S`SELECT x.id, ${uid('x.publicId')} publicId, x.senderId, ${uid('c.publicId')} conv, x.body, x.replyToId, ${uid('r.publicId')} reply FROM TRN_ChatScheduled x
        JOIN TRN_ChatConversation c ON c.id = x.conversationId LEFT JOIN TRN_ChatMessage r ON r.id = x.replyToId AND r.deletedAt IS NULL WHERE x.id = ${id}`))!;
      let failure: string | null = null, sent: number | null = null;
      const me = await loadMe(x.senderId);
      if (!me) failure = 'You no longer have access to chat.';
      else {
        const m = await member(x.conv, me.id).catch((e) => { if (e?.status === 404) return null; throw e; });
        if (!m) failure = 'You are no longer a member of this conversation.';
        else if (x.replyToId && !x.reply) failure = 'The message you replied to is no longer available.';
        else {
          try { sent = (await insertMessage(me, m, { kind: 'TEXT', body: x.body, clientId: x.publicId, replyToId: x.reply })).id; }
          catch (e: any) { if (!e?.status) throw e; failure = String(e.message).slice(0, 200); }
        }
      }
      await exec(S`UPDATE TRN_ChatScheduled SET state = ${failure ? 'FAILED' : 'SENT'}, sentMessageId = ${orNull(sent)}, failureReason = ${orNull(failure)}, updatedAt = SYSUTCDATETIME() WHERE id = ${id} AND state = 'SENDING'`);
      await pushScheduled(x.senderId, id);
    } catch (e) { console.error('[chat] scheduled', id, (e as Error).message); /* stays SENDING: retried after 5 minutes */ }
  }
}
export const pendingFull = async (me: number) => (await one<{ n: number }>(S`SELECT COUNT(*) n FROM TRN_ChatScheduled WHERE senderId = ${me} AND state = 'PENDING' ${none}`))!.n >= LIMITS.maxPendingScheduled;
