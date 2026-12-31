import { defineConfig, devices } from '@playwright/test';

const chromiumLaunchOptions = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ['--no-sandbox', '--disable-gpu'],
    }
  : undefined;

/**
 * Config dedicada para a prova viva de propagação em tempo real (Fase 2B / B4).
 * Roda contra o preview dev real (Worker + Firestore dev), NUNCA contra API stubada.
 * Credenciais e URLs vêm exclusivamente de variáveis de ambiente do runner:
 *   - REALTIME_STORE_URL (ex.: https://dev.luisices.com.br/loja)
 *   - REALTIME_ADMIN_URL (ex.: https://dev.luisices.com.br/produtos-lojinha)
 *   - REALTIME_ADMIN_EMAIL / REALTIME_ADMIN_PASSWORD
 *   - REALTIME_PRODUCT_NAME (nome exato do produto de teste dedicado no dev)
 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'catalog-status-realtime.spec.ts',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    serviceWorkers: 'block',
    launchOptions: chromiumLaunchOptions,
  },
});
