/**
 * Live channel for Chat: WebSocket at /api/chat/ws (through the existing IIS /api rule). Signed in with the normal session cookie and
 * accepted only from our own origin. It carries pushes plus three small signals (typing, delivered, ringing); every change goes through REST.
 * Connections are kept in memory: the API runs as a single process.
 */
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { COOKIE, findSession } from '../../auth/session';
import { config } from '../../lib/config';

interface Conn { ws: WebSocket; userId: number; token: string; alive: boolean }
export interface HubHandlers { connected(userId: number): Promise<unknown>; disconnected(userId: number): Promise<unknown>; typing(userId: number, conversationId: string): Promise<unknown>; delivered(userId: number, conversationId: string, seq: number): Promise<unknown>; ringing(userId: number, callId: string): Promise<unknown>; allowed(userId: number): Promise<boolean> }

const conns = new Map<number, Set<Conn>>();
export const isOnline = (userId: number) => conns.has(userId);
export const onlineUsers = () => [...conns.keys()];
export function push(userIds: Iterable<number>, event: string, data: unknown) {
  const text = JSON.stringify({ event, data });
  for (const id of new Set(userIds)) for (const c of conns.get(id) ?? []) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(text);
}

/** Chat was taken away: drop the live connections now; the browser then finds chat gone. */
export const kick = (userId: number) => { for (const c of conns.get(userId) ?? []) c.ws.close(4401, 'Chat access removed'); };

const cookie = (req: IncomingMessage) => {
  const raw = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  try { return raw && decodeURIComponent(raw); } catch { return undefined; }
};
async function identify(token: string | undefined, h: HubHandlers) {
  if (!token || !config.chatEnabled) return null;
  const s = await findSession(token);
  return s && s.user.isActive && !s.user.mustChangePassword && (await h.allowed(s.userId)) ? s.userId : null;
}
const guard = (p: Promise<unknown>) => void p.catch((e) => console.error('[chat]', (e as Error).message));

export function attachHub(server: Server, h: HubHandlers) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const refuse = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
    if ((req.url ?? '').split('?')[0] !== '/api/chat/ws') return refuse('404 Not Found');
    // Browsers always send Origin on a WebSocket: this is the cross-site protection.
    if (!req.headers.origin || !config.webOrigins.includes(req.headers.origin)) return refuse('403 Forbidden');
    const token = cookie(req);
    identify(token, h).then((userId) => {
      if (!userId) return refuse('401 Unauthorized');
      wss.handleUpgrade(req, socket, head, (ws) => open({ ws, userId, token: token!, alive: true }));
    }, () => refuse('503 Service Unavailable'));
  });

  function open(c: Conn) {
    const first = !conns.has(c.userId);
    if (first) conns.set(c.userId, new Set());
    conns.get(c.userId)!.add(c);
    let budget = 20; // signals per 10 s per tab
    const refill = setInterval(() => (budget = 20), 10_000);
    c.ws.on('pong', () => (c.alive = true));
    c.ws.on('error', () => c.ws.terminate());
    c.ws.on('message', (raw) => {
      if (budget-- <= 0) return;
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m?.method === 'Typing') guard(h.typing(c.userId, String(m.args?.[0])));
      else if (m?.method === 'Delivered') guard(h.delivered(c.userId, String(m.args?.[0]), Number(m.args?.[1])));
      else if (m?.method === 'Ringing') guard(h.ringing(c.userId, String(m.args?.[0])));
    });
    c.ws.on('close', () => {
      clearInterval(refill);
      const set = conns.get(c.userId);
      set?.delete(c);
      if (set && !set.size) { conns.delete(c.userId); guard(h.disconnected(c.userId)); }
    });
    c.ws.send(JSON.stringify({ event: 'ready' }));
    if (first) guard(h.connected(c.userId));
  }

  /** Every 30 s: drop dead connections, and those whose session ended or whose account was disabled. */
  const sweep = setInterval(() => {
    for (const c of [...conns.values()].flatMap((s) => [...s])) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      c.ws.ping();
      identify(c.token, h).then((id) => { if (id !== c.userId) c.ws.close(4401, 'Session ended'); }, () => { /* database blip: check again next time */ });
    }
  }, 30_000);
  return () => { clearInterval(sweep); for (const s of conns.values()) for (const c of s) c.ws.terminate(); wss.close(); };
}
