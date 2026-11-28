import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { config } from './config';
import { badRequest } from './errors';

const ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv', '.txt']);

fs.mkdirSync(config.uploadDir, { recursive: true });

/**
 * Secure upload handling:
 *  - the stored filename is random (the client's name is never used on disk -> no path traversal / overwrite)
 *  - extension allow-list, size cap, max 1 file per request
 *  - the original name is kept only as display metadata (sanitised) and downloads are always forced to
 *    `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`, so uploaded HTML can never execute.
 */
export const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(24).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) return cb(badRequest(`File type ${ext || '(none)'} is not allowed`));
    cb(null, true);
  },
});

export const safeName = (name: string) =>
  path.basename(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').slice(0, 150) || 'file';

export const filePath = (storedName: string) => path.join(config.uploadDir, path.basename(storedName));
