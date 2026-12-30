import { defineConfig, devices } from '@playwright/test';

const chromiumLaunchOptions = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ['--no-sandbox', '--disable-gpu'],
    }
  : undefined;

export default defineConfig({
  testDir: './tests/viewport',
  testMatch: 'catalog-product-preview.spec.ts',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:4174',
    serviceWorkers: 'block',
    launchOptions: chromiumLaunchOptions,
  },
  webServer: {
    // This suite stubs the public catalog HTTP API. CI's .env.local enables
    // Firebase Emulator for the broader E2E suite, so override it for this Vite
    // server to keep PublicCatalog on the deterministic stubbed API path.
    command: 'VITE_USE_FIREBASE_EMULATOR=false npx vite --host 127.0.0.1 --port 4174',
    port: 4174,
    reuseExistingServer: !process.env.CI,
  },
});
