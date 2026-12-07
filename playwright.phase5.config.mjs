import config from './playwright.next.config.mjs';
export default {
  ...config,
  testMatch: '**/phase5.spec.mjs',
  use: { ...config.use, baseURL: 'http://127.0.0.1:4545' },
  webServer: { ...config.webServer, command: 'npm run start -- --port 4545', url: 'http://127.0.0.1:4545/api/health',
    env: { ...config.webServer.env, PORT: '4545', APP_URL: 'http://127.0.0.1:4545', ANALYTICS_ENABLED: 'false', META_ENABLED: 'false', COMMUNICATIONS_MODE: 'off',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', RESEND_API_KEY: '', ARTELO_API_KEY: '' } },
};