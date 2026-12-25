/** Starts the live side of Chat: WebSocket, call monitor, file scanning, scheduled messages. */
import type { Server } from 'http';
import { config } from '../../lib/config';
import { announcePresence, exec, loadMe, member, memberIds, S, seqOf, touchLastSeen } from './core';
import { callWorker, ringing } from './calls';
import { scanWorker } from './files';
import { attachHub, onlineUsers, push } from './hub';
import { scheduledWorker } from './scheduled';

export async function markDelivered(userId: number, conversationId: string, seq: unknown) {
  const n = seqOf(seq);
  if (n === null) return;
  const m = await member(conversationId, userId);
  const changed = await exec(S`UPDATE p SET lastDelivered = ${n} FROM TRN_ChatParticipant p JOIN TRN_ChatConversation c ON c.id = p.conversationId WHERE p.conversationId = ${m.id} AND p.userId = ${userId} AND p.lastDelivered < ${n} AND ${n} <= ISNULL(c.lastMessageId, 0)`);
  if (changed) push((await memberIds(m.id)).filter((u) => u !== userId), 'receipt', { conversationId: m.publicId, userId: String(userId), deliveredSeq: n, readSeq: null });
}

/** Runs `job` again `everyMs` after it finishes, so slow passes never overlap. */
function repeat(name: string, everyMs: number, job: () => Promise<unknown>) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const run = async () => {
    try { await job(); } catch (e) { console.error(`[chat] ${name}`, (e as Error).message); }
    if (!stopped) timer = setTimeout(run, everyMs);
  };
  timer = setTimeout(run, everyMs);
  return () => { stopped = true; clearTimeout(timer); };
}

export function startChat(server: Server) {
  if (!config.chatEnabled) return () => {};
  const stops = [
    attachHub(server, {
      allowed: async (id) => !!(await loadMe(id)),
      connected: async (id) => { await touchLastSeen([id]); await announcePresence([id]); },
      disconnected: async (id) => { await touchLastSeen([id]); await announcePresence([id]); },
      delivered: markDelivered,
      ringing,
      typing: async (id, conversationId) => {
        const m = await member(conversationId, id);
        const me = await loadMe(id);
        push((await memberIds(m.id)).filter((u) => u !== id), 'typing', { conversationId: m.publicId, userId: String(id), name: me?.name ?? '' });
      },
    }),
    repeat('calls', 5000, callWorker),
    repeat('file scan', 3000, scanWorker),
    repeat('scheduled', 5000, scheduledWorker),
    repeat('last seen', 60_000, () => touchLastSeen(onlineUsers())),
  ];
  return () => stops.forEach((s) => s());
}
