import { defineConfig, devices } from '@playwright/test';

// The server comes from tests/e2e/fixtures.ts (one `flow serve --simulate` per worker), not from `webServer`.
export default defineConfig({
    testDir: './tests/e2e',
    fullyParallel: false,
    workers: 1,
    retries: 0,
    timeout: 30_000,
    reporter: [['list']],
    use: {
        locale: 'en-US',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure'
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
});
