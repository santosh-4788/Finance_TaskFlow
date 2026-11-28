import cron from 'node-cron';
import { prisma } from '../lib/db';
import { generateAllOccurrences } from '../services/occurrences';
import { sendPendingEmails } from '../services/mailer';
import { runReminders } from '../services/reminders';

/** Runs `fn`, never overlapping itself and never letting an exception escape. */
function guarded(name: string, fn: () => Promise<unknown>) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (e) {
      console.error(`[job:${name}]`, (e as Error).message);
    } finally {
      running = false;
    }
  };
}

export function startScheduler() {
  const gen = guarded('occurrences', async () => {
    const r = await generateAllOccurrences();
    if (r.created) console.log(`[job:occurrences] created ${r.created} occurrence(s) across ${r.series} series`);
  });
  const rem = guarded('reminders', async () => {
    await runReminders();
    await sendPendingEmails();
  });
  const cleanup = guarded('sessions', async () => {
    await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  });
  void gen(); // top up immediately on boot (idempotent)
  cron.schedule('5 * * * *', gen); // hourly: rolling horizon
  cron.schedule('* * * * *', rem); // every minute: reminders + optional e-mail
  cron.schedule('30 3 * * *', cleanup); // daily housekeeping
  console.log('[scheduler] started');
}
