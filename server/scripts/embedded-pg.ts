/**
 * Starts a real PostgreSQL server (via the `embedded-postgres` npm package) for development on machines
 * without Postgres/Docker. Data lives in ./.pgdata. Keep this process running while you use the app.
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'fs';
import path from 'path';

const dir = path.resolve(__dirname, '..', '.pgdata');
const port = Number(process.env.EMBEDDED_PG_PORT || 54329);

async function main() {
  const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: true });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase('taskflow');
  console.log(`Embedded PostgreSQL ready on port ${port} (database "taskflow"). Ctrl+C to stop.`);
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
