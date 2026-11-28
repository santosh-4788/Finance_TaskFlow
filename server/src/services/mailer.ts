/**
 * Optional e-mail channel. In-app notifications always work; this only activates when SMTP_HOST is set
 * (see .env.example). It is a pure add-on: it reads notifications that have not been e-mailed yet and
 * sends them, then stamps `emailedAt` so nothing is ever e-mailed twice.
 */
import { config } from '../lib/config';
import { prisma } from '../lib/db';

let transport: any;

export async function sendPendingEmails(limit = 50): Promise<number> {
  if (!config.emailEnabled) return 0;
  if (!transport) {
    const nodemailer = await import('nodemailer');
    transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_PORT === 465,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
    });
  }
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const pending = await prisma.notification.findMany({
    where: { emailedAt: null, createdAt: { gte: since }, user: { isActive: true } },
    include: { user: { select: { email: true, name: true } } },
    orderBy: { id: 'asc' },
    take: limit,
  });
  let sent = 0;
  for (const n of pending) {
    try {
      const link = n.instanceId ? `${config.APP_URL}/tasks/${n.instanceId}` : config.APP_URL;
      await transport.sendMail({
        from: config.SMTP_FROM,
        to: n.user.email,
        subject: n.title,
        text: `${n.body}\n\nOpen in TaskFlow: ${link}`,
      });
      await prisma.notification.update({ where: { id: n.id }, data: { emailedAt: new Date() } });
      sent++;
    } catch (e) {
      console.error('[mailer] failed for notification', n.id, (e as Error).message);
      break; // SMTP likely down - retry on the next tick rather than hammering it
    }
  }
  return sent;
}
