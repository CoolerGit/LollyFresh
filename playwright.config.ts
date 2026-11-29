import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:8788',
    trace: 'retain-on-failure',
    // Lets a Windows developer reuse an installed Chrome when Playwright's own browser
    // bundle has not been downloaded. CI and `npx playwright install` need no variable.
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } }
      : {}),
  },
  webServer: {
    command: 'npm run build && node server/index.ts',
    url: 'http://localhost:8788/api/health',
    env: { PORT: '8788', DB_FILE: ':memory:' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
