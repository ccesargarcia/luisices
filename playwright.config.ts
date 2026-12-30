import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';

const chromiumLaunchOptions = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ['--no-sandbox', '--disable-gpu'],
    }
  : undefined;

// Carregar variáveis de ambiente do .env.local e .env.test (se existirem)
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env.test' });


/**
 * Configuração de Testes E2E com Playwright
 *
 * Testes automatizados que simulam interações reais do usuário
 * para garantir que as funcionalidades críticas estão funcionando.
 */
export default defineConfig({
  testDir: './tests/e2e',

  /* Timeout máximo por teste */
  timeout: process.env.CI ? 60 * 1000 : 30 * 1000,

  /* Configuração de expectativas */
  expect: {
    timeout: 5000
  },

  /* Rodar testes em paralelo */
  fullyParallel: true,

  /* Falhar o build se algum teste deixou .only */
  forbidOnly: !!process.env.CI,

  /* Retry em CI */
  retries: process.env.CI ? 1 : 0,

  /* Workers - 2 workers paralelos para aproveitar os 2 vCPUs do GitHub Actions */
  workers: process.env.CI ? 2 : 2,

  /* Reporter */
  reporter: [
    ['html', { open: 'never' }],
    ['list']
  ],

  /* Configuração compartilhada */
  use: {
    /* URL base para testes */
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:4173',

    /* Trace on primeira falha */
    trace: 'on-first-retry',

    /* Screenshot em falha */
    screenshot: 'only-on-failure',

    /* Vídeo - gravar APENAS se houver falha (economiza processamento pesado de encode de 150 vídeos) */
    video: 'retain-on-failure',

    /* Desabilitar service workers para evitar cache */
    serviceWorkers: 'block',
    launchOptions: chromiumLaunchOptions,
  },

  /* Configurar projetos para diferentes navegadores */
  projects: [
    { name: 'setup', testMatch: /.*\.setup\.ts/ },
    {
      name: 'chromium',
      use: { 
        ...devices['Desktop Chrome'],
        storageState: 'playwright/.auth/user.json',
      },
      dependencies: ['setup'],
    },
    {
      name: 'mobile-chromium',
      testMatch: /responsive\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
        storageState: 'playwright/.auth/user.json',
      },
      dependencies: ['setup'],
    },

    // Descomente para testar em outros navegadores
    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'] },
    // },

    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'] },
    // },

    /* Mobile viewports (opcional) */
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
  ],

  /* Servidor local para rodar os testes */
  webServer: {
    command: 'npx vite preview --port 4173',
    port: 4173,
    reuseExistingServer: !process.env.CI,
  },
});
