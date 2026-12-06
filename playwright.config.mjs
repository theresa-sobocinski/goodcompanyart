import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './test/browser',
  outputDir: '.local/playwright-results',
  fullyParallel: false,
  use: { baseURL: 'http://127.0.0.1:4343' },
  projects: [{ name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }],
  webServer: { command: 'node server.mjs', url: 'http://127.0.0.1:4343/api/health', reuseExistingServer: false,
    env: { PORT: '4343', HOST: '127.0.0.1', APP_URL: 'http://127.0.0.1:4343',
      STRIPE_SECRET_KEY: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '', GALLERY_WORKER_ENABLED: 'false' } },
});