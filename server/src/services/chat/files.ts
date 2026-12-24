/**
 * Chat attachments. Stored under a random name in CHAT_FILES_DIR (outside the website), content checked against the extension, and
 * scanned by Windows Defender before anyone can download them.
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import multer from 'multer';
import { config } from '../../lib/config';
import { badRequest } from '../../lib/errors';
import { CATEGORY, exec, memberIds, one, pushMessage, rows, S } from './core';
import { push } from './hub';

export const root = config.chatFilesDir;
export const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };
const DEFENDER = 'C:\\Program Files\\Windows Defender\\MpCmdRun.exe';
export const extOf = (name: string) => path.extname(name).slice(1).toLowerCase();
export const storedPath = (key: string) => path.join(root, path.basename(key));

export const chatUpload = multer({
  storage: multer.diskStorage({ destination: (_q, _f, cb) => fs.mkdir(root, { recursive: true }, (e) => cb(e, root)), filename: (_q, _f, cb) => cb(null, crypto.randomBytes(24).toString('hex')) }),
  limits: { fileSize: config.CHAT_MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5, fieldSize: 20_000 },
  fileFilter: (_q, f, cb) => { const e = extOf(f.originalname); if (CATEGORY[e]) cb(null, true); else cb(badRequest(`Files of type .${e || '?'} cannot be shared. Allowed: images, PDF, Word, Excel, PowerPoint, text, CSV and ZIP.`)); },
}).single('file');

const ZIP = ['504b0304', '504b0506'], OLE = ['d0cf11e0a1b11ae1'];
const SIG: Record<string, string[]> = { png: ['89504e470d0a1a0a'], jpg: ['ffd8ff'], jpeg: ['ffd8ff'], gif: ['474946383761', '474946383961'], webp: ['52494646'], pdf: ['255044462d'], docx: ZIP, xlsx: ZIP, pptx: ZIP, zip: ZIP, doc: OLE, xls: OLE, ppt: OLE };
const DAMAGED = 'The file is damaged or not a valid archive, so it was not shared.';
/** ZIP and Office files must be readable archives; Office files must not carry macros. */
function checkArchive(b: Buffer, ext: string) {
  const end = b.lastIndexOf(Buffer.from('504b0506', 'hex'));
  const entries: { name: string; method: number; size: number; at: number }[] = [];
  try {
    if (end < 0) throw 0;
    const count = b.readUInt16LE(end + 10);
    for (let i = 0, p = b.readUInt32LE(end + 16); i < count; i++) {
      if (b.readUInt32LE(p) !== 0x02014b50) throw 0;
      const n = b.readUInt16LE(p + 28);
      entries.push({ name: b.toString('utf8', p + 46, p + 46 + n), method: b.readUInt16LE(p + 10), size: b.readUInt32LE(p + 20), at: b.readUInt32LE(p + 42) });
      p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    }
  } catch { throw badRequest(DAMAGED); }
  if (ext === 'zip') return;
  const ct = entries.find((e) => e.name.toLowerCase() === '[content_types].xml');
  if (!ct) throw badRequest(`This file is not a valid .${ext} file.`);
  let types: string;
  try {
    const from = ct.at + 30 + b.readUInt16LE(ct.at + 26) + b.readUInt16LE(ct.at + 28);
    const raw = b.subarray(from, from + ct.size);
    types = (ct.method ? zlib.inflateRawSync(raw, { maxOutputLength: 5_000_000 }) : raw).toString('utf8');
  } catch { throw badRequest(DAMAGED); }
  if (/macroEnabled/i.test(types) || entries.some((e) => /vbaProject\.bin$|activeX.*\.bin$/i.test(e.name)))
    throw badRequest('Office files with macros cannot be shared. Save it without macros (.docx, .xlsx, .pptx) and try again.');
}
/** Refuses a file whose content is not what its name says. */
export async function checkContent(file: string, ext: string) {
  const h = await fs.promises.open(file, 'r');
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(8192), 0, 8192, 0);
    const head = buffer.subarray(0, bytesRead);
    const ok = ext === 'txt' || ext === 'csv' ? head.toString('latin1', 0, 2) !== 'MZ' && (!head.includes(0) || head[0] === 0xff || head[0] === 0xfe) : SIG[ext]!.some((s) => head.toString('hex').startsWith(s)) && (ext !== 'webp' || head.toString('latin1', 8, 12) === 'WEBP');
    if (!bytesRead || !ok) throw badRequest(bytesRead ? `This file is not a valid .${ext} file.` : 'The file is empty.');
    if (SIG[ext] === ZIP) checkArchive(await fs.promises.readFile(file), ext);
  } finally { await h.close(); }
}
/** Multer reads names as latin1; browsers send UTF-8. Keeps the extension when shortening. */
export function displayName(raw: string) {
  const utf = Buffer.from(raw, 'latin1').toString('utf8');
  // eslint-disable-next-line no-control-regex
  const name = path.basename((utf.includes('\ufffd') ? raw : utf).replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '').trim() || 'file';
  const ext = path.extname(name);
  return name.length > 200 ? name.slice(0, 200 - ext.length) + ext : name;
}
export const discard = (key: string) => fs.promises.unlink(storedPath(key)).catch(() => {});
/** Forwarded copies share one stored file: it goes when the last one does. */
export async function discardIfUnused(key: string) { if (!(await one(S`SELECT TOP (1) id FROM TRN_ChatFile WHERE storageKey = ${key} AND deletedAt IS NULL`))) await discard(key); }

const scan = (file: string) => new Promise<'CLEAN' | 'BLOCKED' | 'ERROR'>((done) => {
  if (config.CHAT_SCAN !== 'true') return done('CLEAN');
  if (!fs.existsSync(file)) return done('BLOCKED'); // removed by real-time protection
  execFile(DEFENDER, ['-Scan', '-ScanType', '3', '-File', file, '-DisableRemediation'], { timeout: 120_000, windowsHide: true }, (e) => done(!e ? 'CLEAN' : (e as { code?: unknown }).code === 2 ? 'BLOCKED' : 'ERROR'));
});
let scanning = false;
export async function scanWorker() {
  if (scanning) return;
  scanning = true;
  try {
    for (;;) {
      const f = await one<{ id: number; messageId: number | null; conversationId: number; storageKey: string; scanAttempts: number }>(S`SELECT TOP (1) id, messageId, conversationId, storageKey, scanAttempts FROM TRN_ChatFile WHERE scanStatus = 'PENDING' AND deletedAt IS NULL ORDER BY id`);
      if (!f) return;
      const r = await scan(storedPath(f.storageKey));
      // A failed scan is retried twice, then the file stays unavailable: never served unchecked.
      const status = r === 'ERROR' && f.scanAttempts < 2 ? 'PENDING' : r;
      // Copies forwarded while the scan ran share the file, so they share the result.
      const done = await rows<{ messageId: number | null; conversationId: number }>(S`UPDATE TRN_ChatFile SET scanStatus = ${status}, scanAttempts = scanAttempts + 1 OUTPUT inserted.messageId, inserted.conversationId WHERE storageKey = ${f.storageKey} AND scanStatus = 'PENDING'`);
      if (status === 'PENDING') return;
      if (status === 'BLOCKED') await discard(f.storageKey);
      for (const d of done) {
        if (d.messageId) await pushMessage(d.conversationId, 'message.updated', d.messageId);
        else push(await memberIds(d.conversationId), 'conversation.changed', { id: (await one<{ p: string }>(S`SELECT LOWER(CONVERT(CHAR(36), publicId)) p FROM TRN_ChatConversation WHERE id = ${d.conversationId}`))!.p });
      }
    }
  } finally { scanning = false; }
}
export const deleteFilesOf = (messageId: number, tx: Parameters<typeof exec>[1]) => rows<{ storageKey: string }>(S`UPDATE TRN_ChatFile SET deletedAt = SYSUTCDATETIME() OUTPUT inserted.storageKey WHERE messageId = ${messageId} AND deletedAt IS NULL`, tx);
