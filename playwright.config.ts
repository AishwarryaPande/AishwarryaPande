import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  expect: {
    timeout: 10_000
  },
  fullyParallel: true,
  reporter: [['html', { open: 'never' }]],
  use: {
    headless: true,
    trace: 'on-first-retry'
  }
});
