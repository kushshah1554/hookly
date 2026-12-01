import { defineConfig } from 'vitest/config';

// Needs PostgreSQL and Floci running (docker compose up -d).
export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false, // files share one database
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
