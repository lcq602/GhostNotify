import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.js',
  use: {
    baseURL: 'http://127.0.0.1:1437',
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    viewport: { width: 420, height: 640 },
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  },
  webServer: {
    command: 'npm run dev -- --port 1437',
    url: 'http://127.0.0.1:1437',
    reuseExistingServer: false,
  },
});
