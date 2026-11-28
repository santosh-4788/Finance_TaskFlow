import { createApp } from './app';
import { startScheduler } from './jobs/scheduler';
import { config } from './lib/config';
import { prisma } from './lib/db';
import { applyStoredTimezone } from './services/settings';

async function main() {
  await prisma.$connect();
  await applyStoredTimezone(prisma);
  const app = createApp();
  const server = app.listen(config.PORT, () => console.log(`TaskFlow API listening on http://localhost:${config.PORT} (${config.NODE_ENV})`));
  if (config.schedulerEnabled) startScheduler();
  const shutdown = async () => {
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
main().catch((e) => {
  console.error('Failed to start:', e);
  process.exit(1);
});
