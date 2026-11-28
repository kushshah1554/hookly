import { execFileSync } from 'node:child_process';
import { testDatabaseUrl } from './load-env.js';

/** Brings the test database up to the latest migration (creating it if needed). */
export default function setup() {
  execFileSync('pnpm', ['--filter', '@hookly/db', 'exec', 'prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    stdio: 'inherit',
  });
}
