import { createApp } from './app';
import { startScheduler } from './jobs/scheduler';
import { config } from './lib/config';
import { prisma } from './lib/db';
import { startChat } from './services/chat';
import { applyStoredTimezone } from './services/settings';

async function main() {
  await prisma.$connect();
  await applyStoredTimezone(prisma);
  const app = createApp();
  // HOST (optional): bind address, e.g. 127.0.0.1 behind the IIS reverse proxy so the API is not reachable from outside.
  const host = process.env.HOST || undefined;
  const server = app.listen(config.PORT, host as string, () => console.log(`OneTask API listening on http://${host ?? 'localhost'}:${config.PORT} (${config.NODE_ENV})`));
  if (config.schedulerEnabled) startScheduler();
  const stopChat = startChat(server);
  const shutdown = async () => {
    stopChat();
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
