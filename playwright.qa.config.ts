import { defineConfig } from '@playwright/test';

// Deliberately independent of the guest suite and its evidence uploads.
export default defineConfig({
  testDir: './e2e/qa',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  reporter: './e2e/qa/reporter.ts',
  preserveOutput: 'never',
  use: {
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    // Chromium has no need for the runner's OIDC request credentials.
    launchOptions: {
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !name.startsWith('ACTIONS_ID_TOKEN_'),
        ),
      ) as Record<string, string>,
    },
  },
});
