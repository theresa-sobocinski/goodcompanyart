import config from './playwright.config.mjs';
export default {
  ...config,
  use: { ...config.use, baseURL: 'http://127.0.0.1:4444' },
  webServer: {
    command: 'npm run start -- --port 4444',
    url: 'http://127.0.0.1:4444/api/health', reuseExistingServer: false,
    env: { ...config.webServer.env, PORT: '4444', APP_URL: 'http://127.0.0.1:4444',
      APP_ENV: 'test', DOTENV_CONFIG_PATH: '/dev/null', GENERATION_ENABLED: 'false',
      SUPABASE_SECRET_KEY: '', NEXT_PUBLIC_SUPABASE_URL: '', NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      FULFILLMENT_MODE: 'mock', PRODUCTION_FULFILLMENT_ENABLED: 'false', PRINT_WORKER_ENABLED: 'false' },
  },
};