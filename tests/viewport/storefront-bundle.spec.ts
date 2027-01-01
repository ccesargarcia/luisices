import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('build público não baixa charts nem serviços Firebase administrativos', async ({ page }) => {
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      products: [{
        id: 'bundle-product',
        name: 'Produto de verificação do bundle',
        category: 'Papelaria',
        price: 25,
        description: 'Produto de teste.',
        imageUrl: 'https://example.test/product.webp',
        active: true,
      }],
      storefrontSettings: {
        storePublished: true,
        catalogStoreMode: 'cart',
        featureFlags: { enableOnlineOrders: true },
        businessName: 'Luisices',
      },
    }),
  }));

  const scriptRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(new URL(request.url()).pathname);
  });

  await page.goto('/loja');
  await expect(page.getByRole('button', {
    name: 'Adicionar à Sacola: Produto de verificação do bundle, personalizar',
  })).toBeVisible();
  await expect.poll(() => scriptRequests.some((path) => /vendor-firebase-firestore/.test(path))).toBe(true);

  expect(scriptRequests.filter((path) => /vendor-charts|vendor-firebase-(auth|database|functions|storage|analytics|performance)/.test(path))).toEqual([]);
});

test('build público legado sem settings usa apenas Firestore público', async ({ page }) => {
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ products: [{
      id: 'legacy-bundle-product',
      name: 'Produto de resposta legada',
      category: 'Papelaria',
      price: 25,
      description: 'Produto de teste.',
      imageUrl: 'https://example.test/product.webp',
      active: true,
    }] }),
  }));
  await page.route(/firestore\.googleapis\.com/, (route) => route.abort());

  const scriptRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(new URL(request.url()).pathname);
  });

  await page.goto('/loja');
  await expect(page.getByRole('button', {
    name: 'Adicionar à Sacola: Produto de resposta legada, personalizar',
  })).toBeVisible();
  await expect.poll(() => scriptRequests.some((path) => /vendor-firebase-firestore/.test(path))).toBe(true);

  expect(scriptRequests.filter((path) => /vendor-charts|vendor-firebase-(auth|database|functions|storage|analytics|performance)/.test(path))).toEqual([]);
});

test('build público usa fallback callable mínimo quando a API Edge falha', async ({ page }) => {
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'temporarily unavailable' }),
  }));
  await page.route(/firestore\.googleapis\.com/, (route) => route.abort());
  await page.route(/cloudfunctions\.net\/.+getPublicCatalogProducts/, (route) => route.abort());

  const scriptRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(new URL(request.url()).pathname);
  });

  await page.goto('/loja');
  await expect.poll(() => scriptRequests.some((path) => /vendor-firebase-functions/.test(path))).toBe(true);
  await expect.poll(() => scriptRequests.some((path) => /vendor-firebase-firestore/.test(path))).toBe(true);

  expect(scriptRequests.filter((path) => /vendor-charts|vendor-firebase-(auth|storage|database|analytics|performance)/.test(path))).toEqual([]);
});

test('módulo Reports mantém charts disponíveis quando solicitado', async ({ page }) => {
  const assetsDirectory = resolve(process.cwd(), 'dist/assets');
  const files = await readdir(assetsDirectory);
  const reportsFile = files.find((file) => /^Reports-[\w-]+\.js$/.test(file));
  const chartsFile = files.find((file) => /^vendor-charts-[\w-]+\.js$/.test(file));
  expect(reportsFile).toBeTruthy();
  expect(chartsFile).toBeTruthy();
  expect(await readFile(resolve(assetsDirectory, reportsFile!), 'utf8')).toContain(chartsFile!);

  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ products: [], storefrontSettings: { storePublished: true } }),
  }));
  const scriptRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(new URL(request.url()).pathname);
  });
  await page.goto('/loja');
  await page.evaluate(async (url) => { await import(url); }, `/assets/${reportsFile}`);

  await expect.poll(() => scriptRequests.some((path) => path.endsWith(`/${chartsFile}`))).toBe(true);
});
