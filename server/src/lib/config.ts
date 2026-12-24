import path from 'path';
import { z } from 'zod';

try {
  // Node >= 20.12. Silently ignore a missing .env (CI / containers pass real env vars).
  (process as any).loadEnvFile?.(path.resolve(__dirname, '..', '..', '.env'));
} catch {
  /* no .env file */
}

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_HOURS: z.coerce.number().default(12),
  COOKIE_SECURE: z.string().default('false'),
  ORG_TIMEZONE: z.string().default('Asia/Kolkata'),
  RECURRENCE_HORIZON_DAYS: z.coerce.number().default(60),
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_MB: z.coerce.number().default(10),
  ENABLE_SCHEDULER: z.string().default('true'),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().default('OneTask <no-reply@example.com>'),
  APP_URL: z.string().default('http://localhost:5173'),
  /** Confidential administrator accounts (comma-separated e-mails): invisible to every other user. */
  HIDDEN_ACCOUNTS: z.string().default('santosh.yadav@oneinsure.com'),
  /** Chat (needs sql/TaskFlow_MSSQL_04_Chat.sql). Off until switched on. */
  CHAT_ENABLED: z.string().default('false'),
  CHAT_FILES_DIR: z.string().default('./chat-files'),
  CHAT_MAX_UPLOAD_MB: z.coerce.number().default(25),
  /** 'true': every chat file is checked by Windows Defender before anyone can download it. */
  CHAT_SCAN: z.string().default('true'),
  /** Audio / video calls (LiveKit). Leave the key empty to keep calls switched off. */
  LIVEKIT_URL: z.string().default('http://127.0.0.1:7880'),
  LIVEKIT_PUBLIC_URL: z.string().default(''),
  LIVEKIT_API_KEY: z.string().default(''),
  LIVEKIT_API_SECRET: z.string().default(''),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error(
    'Invalid environment configuration:\n',
    parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'),
  );
  process.exit(1);
}
const env = parsed.data;

export const config = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  cookieSecure: env.COOKIE_SECURE === 'true',
  schedulerEnabled: env.ENABLE_SCHEDULER === 'true',
  webOrigins: env.WEB_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  chatEnabled: env.CHAT_ENABLED === 'true',
  chatFilesDir: path.resolve(process.cwd(), env.CHAT_FILES_DIR),
  uploadDir: path.resolve(process.cwd(), env.UPLOAD_DIR),
  maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
  emailEnabled: !!env.SMTP_HOST,
  hiddenAccounts: env.HIDDEN_ACCOUNTS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
};
