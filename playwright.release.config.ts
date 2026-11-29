import { defineConfig } from '@playwright/test';

/**
 * The same public-website tests (e2e-judge) on the unified ClinBridge build that Firebase Hosting publishes:
 * npm run build:release && npm run test:release. Tests that only apply to one build say so (RELEASE in e2e-judge/site.ts).
 */
process.env.SITE_BUILD = 'dist-release';
export default defineConfig({
  testDir: './e2e-judge',
  outputDir: 'test-results/release',
  timeout: 120_000,
  retries: 0,
  use: {
    baseURL: 'http://localhost:4287',
    viewport: { width: 1366, height: 768 },
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  },
  webServer: [
    { command: 'npx vite preview --mode release --port 4287 --strictPort', port: 4287, reuseExistingServer: false },
    // The same build with FAKE Firebase values, in its own folder: only for e2e-judge/ai.spec.ts, never published.
    {
      command: 'npx vite build --mode release --outDir dist-release-ai && npx vite preview --mode release --outDir dist-release-ai --port 4288 --strictPort',
      port: 4288, reuseExistingServer: false, timeout: 180_000,
      env: { VITE_FIREBASE_API_KEY: 'e2e-fake-not-a-real-key', VITE_FIREBASE_PROJECT_ID: 'e2e-fake-project', VITE_FIREBASE_APP_ID: '1:000000000000:web:e2efake', VITE_FIREBASE_APPCHECK_SITE_KEY: 'e2e-fake-site-key' },
    },
  ],
});
