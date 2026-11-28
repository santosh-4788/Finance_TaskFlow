import { defineConfig } from 'vitest/config';

// Tests run against the TaskFlow SQL Server database from server/.env (DATABASE_URL). They only create throw-away
// people (@test.local) and their own data; tests/global-setup.ts removes all of it afterwards and restores settings.
export default defineConfig({
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000, // remote database
    hookTimeout: 180_000,
    env: {
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-secret-test-secret-test-secret-1234',
      ENABLE_SCHEDULER: 'false',
      UPLOAD_DIR: './.test-uploads',
      RECURRENCE_HORIZON_DAYS: '60',
    },
  },
});
