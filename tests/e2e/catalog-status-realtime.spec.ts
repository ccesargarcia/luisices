import { expect, test, type Page, type Response } from '@playwright/test';

/**
 * Prova viva decisiva — Fase 2B (status em tempo real painel → lojinha aberta).
 *
 * Cenário B4 (FRONT-QA) / CA-1 & CA-2 (PO):
 *   1. Visitante abre a lojinha dev anônima, confirma o produto visível/ativo e
 *      mantém a aba aberta e parada (sem reload, sem navegação).
 *   2. Admin, em segundo contexto, troca o status do produto dedicado:
 *      ativo → pausado → ativo → oculto → ativo.
 *   3. A aba aberta da lojinha deve refletir cada troca em ≤ PO_CEILING_MS (30s)
 *      (meta de engenharia: ≤ 10s), sem reload, registrando X-Edge-Cache e tempos.
 *
 * NOTA: Este teste requer deploy da Fase 2A + 2B no preview dev e credenciais de
 * teste via env vars. Não roda em CI de PR nem com API stubada.
 */

const STORE_URL = process.env.REALTIME_STORE_URL;
const ADMIN_URL = process.env.REALTIME_ADMIN_URL;
const ADMIN_EMAIL = process.env.REALTIME_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.REALTIME_ADMIN_PASSWORD;
const PRODUCT_NAME = process.env.REALTIME_PRODUCT_NAME;

const PO_CEILING_MS = 30_000;
const ENGINEERING_TARGET_MS = 10_000;

interface CatalogFetchLog {
  url: string;
  status: number;
  edgeCache: string | null;
  timestamp: number;
}

function isRealtimeEnvReady(): boolean {
  return Boolean(STORE_URL && ADMIN_URL && ADMIN_EMAIL && ADMIN_PASSWORD && PRODUCT_NAME);
}

async function loginAdmin(page: Page): Promise<void> {
  await page.goto(ADMIN_URL!, { waitUntil: 'domcontentloaded' });
  const emailInput = page.locator('input[type="email"]');
  if (await emailInput.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await emailInput.fill(ADMIN_EMAIL!);
    await page.locator('input[type="password"]').fill(ADMIN_PASSWORD!);
    await page.getByRole('button', { name: /entrar|acessar|login/i }).click();
    await page.waitForURL((url) => url.pathname.includes('produtos'), { timeout: 30_000 });
  }
  await expect(page.getByText(PRODUCT_NAME!, { exact: false }).first()).toBeVisible({ timeout: 20_000 });
}

async function changeProductStatus(
  page: Page,
  targetLabel: 'Ativo' | 'Pausado' | 'Oculto',
): Promise<number> {
  const card = page.locator('article, [data-testid*="product"], tr, .rounded-xl')
    .filter({ hasText: PRODUCT_NAME! })
    .first();
  await expect(card).toBeVisible({ timeout: 10_000 });

  const trigger = card.getByRole('combobox').first();
  await trigger.click();
  await page.getByRole('option', { name: targetLabel, exact: true }).click();
  const startedAt = Date.now();
  await expect(trigger).toContainText(targetLabel, { timeout: 10_000 });
  return startedAt;
}

test.describe('Catalog status realtime (preview dev, two contexts)', () => {
  test.skip(
    !isRealtimeEnvReady(),
    'Defina REALTIME_STORE_URL, REALTIME_ADMIN_URL, REALTIME_ADMIN_EMAIL, REALTIME_ADMIN_PASSWORD e REALTIME_PRODUCT_NAME para rodar contra o preview dev real.',
  );

  test('lojinha aberta reflete pausar → reativar → ocultar → reativar sem reload dentro de 30s', async ({ browser }) => {
    const visitorContext = await browser.newContext();
    const adminContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    const adminPage = await adminContext.newPage();

    const fetchLogs: CatalogFetchLog[] = [];
    visitorPage.on('response', (response: Response) => {
      if (response.url().includes('/api/public-catalog-products')) {
        fetchLogs.push({
          url: response.url(),
          status: response.status(),
          edgeCache: response.headers()['x-edge-cache'] ?? null,
          timestamp: Date.now(),
        });
      }
    });

    try {
      // 1. Admin autentica e confirma produto visível no painel
      await loginAdmin(adminPage);

      // 2. Visitante abre lojinha e mantém a aba parada (sem reload)
      await visitorPage.goto(STORE_URL!, { waitUntil: 'domcontentloaded' });
      const visitorCard = visitorPage.locator('article, [data-testid*="catalog-card"], .group')
        .filter({ hasText: PRODUCT_NAME! })
        .first();
      await expect(visitorCard).toBeVisible({ timeout: 20_000 });

      const measurements: Array<{ step: string; elapsedMs: number; edgeCache: string | null }> = [];
      const recordMeasurement = (step: string, startedAt: number) => {
        const elapsedMs = Date.now() - startedAt;
        const latestLog = fetchLogs[fetchLogs.length - 1];
        measurements.push({ step, elapsedMs, edgeCache: latestLog?.edgeCache ?? null });
        expect(elapsedMs, `${step} excedeu o teto de 30s do P.O.`).toBeLessThanOrEqual(PO_CEILING_MS);
      };

      // Passo 1: ativo → pausado (véu "Pausado" aparece sem reload)
      const tPause = await changeProductStatus(adminPage, 'Pausado');
      await expect(visitorCard.getByText(/pausado/i)).toBeVisible({ timeout: PO_CEILING_MS });
      recordMeasurement('ativo → pausado', tPause);

      // Passo 2: pausado → ativo (véu "Pausado" some sem reload)
      const tResumeFromPause = await changeProductStatus(adminPage, 'Ativo');
      await expect(visitorCard.getByText(/pausado/i)).toBeHidden({ timeout: PO_CEILING_MS });
      recordMeasurement('pausado → ativo', tResumeFromPause);

      // Passo 3: ativo → oculto (card some sem reload)
      const tHide = await changeProductStatus(adminPage, 'Oculto');
      await expect(visitorCard).toBeHidden({ timeout: PO_CEILING_MS });
      recordMeasurement('ativo → oculto', tHide);

      // Passo 4: oculto → ativo (regressão literal: card reaparece sem reload)
      const tResumeFromHidden = await changeProductStatus(adminPage, 'Ativo');
      await expect(visitorCard).toBeVisible({ timeout: PO_CEILING_MS });
      recordMeasurement('oculto → ativo', tResumeFromHidden);

      console.info('Realtime measurements (ms):', JSON.stringify(measurements, null, 2));
      console.info(`Engineering target (<= ${ENGINEERING_TARGET_MS}ms):`, measurements.every((m) => m.elapsedMs <= ENGINEERING_TARGET_MS));
      console.info('Edge cache headers observed:', fetchLogs.map((l) => `${l.status} X-Edge-Cache=${l.edgeCache}`));
    } finally {
      await visitorContext.close();
      await adminContext.close();
    }
  });
});
