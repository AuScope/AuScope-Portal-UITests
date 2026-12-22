import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0, // process.env.CI ? 1 : 0, // 1 retry on CI prevents 3x 3-minute hangs on genuinely broken layers
  timeout: 240_000, // 4 minutes per test (default is 30 seconds)
  workers: process.env.CI ? 1 : 2,
  reporter: [
    ['list'],
    ['./layer-summary-reporter.ts']
  ],
  globalSetup: require.resolve('./global-setup'),
  use: {
    trace: 'on-first-retry',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        deviceScaleFactor: 1, // Avoids 2x pixel rendering overhead on SwiftShader
        headless: true,
        launchOptions: {
          args: [
            '--use-gl=angle',
            ...(process.env.CI
              ? [
                  '--use-angle=swiftshader',
                  '--enable-unsafe-swiftshader', // Unlocks hardware-emulated WebGL in newer Chromium
                  '--disable-gpu-vsync',         // Stops 60fps frame-pacing stalls on CPU rendering
                  '--disable-dev-shm-usage',     // Prevents 64MB /dev/shm memory bottlenecks on Linux CI
                ]
              : ['--use-angle=metal']),
            '--enable-webgl',
            '--ignore-gpu-blocklist',
          ],
        },
      },
    },

    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },

    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
