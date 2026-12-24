// Smoke tests: the production build, served by `vite preview`, with a mocked API.
// npm run build && npm run e2e
// Performance benchmark (e2e/perf/): npm run build && npm run bench
//   BENCH_BUILD_DIR=path/to/other/build compares with another build
// E2E_PORT=4273 serves the build on another port: a server already on the port is reused (except in CI)
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT || 4173);

export default defineConfig({
  testDir: './e2e',
  testMatch: process.env.BENCH ? '**/*.bench.js' : '**/*.spec.js',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Each test has its own page and mocks: the tests of a file run in parallel too, so a long file doesn't hold a worker
  // (or a shard) alone. By default Playwright uses half the cores: CI's machines run nothing else meanwhile
  fullyParallel: !process.env.BENCH,
  workers: process.env.CI ? '100%' : undefined,
  reporter: process.env.CI ? [['list'], ['junit', { outputFile: 'e2e-junit.xml' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    // Traces snapshot the page at each action: with big pages, that's most of what the benchmark would measure, and a
    // quarter of the suite's time. CI records them only when it runs a failed test again; locally there are no retries
    trace: process.env.BENCH ? 'off' : process.env.CI ? 'on-first-retry' : 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      // To use a browser that's already installed instead of `npx playwright install chromium`
      launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined },
    },
  }],
  webServer: {
    command: `npx vite preview --port ${port} --strictPort${process.env.BENCH_BUILD_DIR ? ` --outDir ${process.env.BENCH_BUILD_DIR}` : ''}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
  },
});
