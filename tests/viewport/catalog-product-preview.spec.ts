import { expect, test } from '@playwright/test';

const FIXTURE = '/tests/viewport/catalog-product-preview.fixture.html';
const PUBLIC_CATALOG_FIXTURE = '/tests/viewport/catalog-product-preview-public-catalog.fixture.html';
const PUBLIC_TEST_PRODUCT = {
  id: 'preview-route-product',
  name: 'Caderno de teste da rota',
  category: 'Papelaria artesanal',
  price: 84.5,
  description: 'Produto real renderizado por PublicCatalog.',
  leadTimeDays: 5,
  imageUrl: 'https://example.com/caderno.jpg',
  isCustomizable: true,
  active: true,
};

async function stubPublicCatalogApi(page: import('@playwright/test').Page) {
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      products: [PUBLIC_TEST_PRODUCT],
      storefrontSettings: {
        storePublished: true,
        catalogStoreMode: 'cart',
        featureFlags: { enableOnlineOrders: true },
        businessName: 'Luisices',
        whatsapp: '11999999999',
      },
    }),
  }));
}

async function openPreview(page: import('@playwright/test').Page) {
  await page.goto(FIXTURE);
  await page.getByRole('button', { name: 'Abrir prévia' }).click();
  return page.getByRole('dialog');
}

test('desktop curto mantém detalhes longos e CTA alcançáveis por rolagem', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 430 });
  const dialog = await openPreview(page);

  await expect(dialog).toBeVisible();
  const labelledBy = await dialog.getAttribute('aria-labelledby');
  expect(await dialog.getAttribute('aria-modal')).toBe('true');
  expect(labelledBy).toBeTruthy();
  await expect.poll(() => page.evaluate((id) => document.getElementById(id!)?.textContent, labelledBy))
    .toBe('Caderno artesanal personalizado com descrição extensa');
  await expect(dialog.getByRole('heading', { name: /Caderno artesanal personalizado/ })).toBeVisible();
  await expect(dialog.getByLabel('Nome ou tema para personalização:')).toHaveValue('Nome inicial');
  await expect(dialog.getByRole('button', { name: 'Adicionar à Sacola' })).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => getComputedStyle(element).overflowY)).toMatch(/auto|scroll/);

  const canScroll = await dialog.evaluate((element) => element.scrollHeight > element.clientHeight);
  expect(canScroll).toBe(true);
  await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).scrollIntoViewIfNeeded();
  await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).click();
  await expect(page.getByTestId('fixture-state')).toContainText('added:preview-long-product:Nome inicial');
});

test('portal recebe tema da loja e atualiza variáveis quando a configuração muda', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const dialog = await openPreview(page);
  const addButton = dialog.getByRole('button', { name: 'Adicionar à Sacola' });

  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe('rgb(18, 52, 86)');
  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).color))
    .toBe('rgb(255, 255, 255)');
  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).borderTopColor))
    .toBe('rgb(18, 52, 86)');
  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).borderTopLeftRadius))
    .toBe('24px');

  await page.evaluate(() => window.dispatchEvent(new Event('preview:change-style')));
  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe('rgb(124, 58, 237)');
  await expect.poll(() => addButton.evaluate((element) => getComputedStyle(element).borderTopLeftRadius))
    .toBe('8px');
});

test('mobile mantém X, compartilhamento, personalização e CTA utilizáveis com viewport reduzida', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPreview(page);
  const drawer = page.locator('[data-slot="drawer-content"]');
  await expect(drawer).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Fechar prévia' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copiar link do produto' })).toBeVisible();
  expect(await dialog.getAttribute('aria-modal')).toBe('true');
  const labelledBy = await dialog.getAttribute('aria-labelledby');
  expect(labelledBy).toBeTruthy();
  await expect.poll(() => page.evaluate((id) => document.getElementById(id!)?.textContent, labelledBy))
    .toBe('Caderno artesanal personalizado com descrição extensa');
  await expect(dialog.getByRole('link', { name: 'Compartilhar Caderno artesanal personalizado com descrição extensa no WhatsApp' }))
    .toHaveAttribute('href', /preview-long-product/);

  const scrollRegion = drawer.locator(':scope > div').last();
  await expect.poll(() => scrollRegion.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  await expect.poll(() => scrollRegion.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  await dialog.getByLabel('Nome ou tema para personalização:').focus();
  await dialog.getByLabel('Nome ou tema para personalização:').fill('Tema de teste');
  await page.setViewportSize({ width: 390, height: 430 });
  await expect(dialog.getByRole('button', { name: 'Fechar prévia' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).scrollIntoViewIfNeeded();
  const ctaBox = await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).boundingBox();
  expect(ctaBox).not.toBeNull();
  expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(430);

  await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).click();
  await expect(page.getByTestId('fixture-state')).toContainText('added:preview-long-product:Tema de teste');
});

test('troca produto e breakpoint preserva personalização e sacola nos dois sentidos', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPreview(page);
  await dialog.getByLabel('Nome ou tema para personalização:').fill('Tema persiste');
  await page.evaluate(() => window.dispatchEvent(new Event('preview:change-product')));
  await expect(dialog.getByRole('heading', { name: 'Produto atualizado da lojinha' })).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 700 });

  const desktopDialog = page.getByRole('dialog');
  await expect(desktopDialog).toBeVisible();
  await expect(desktopDialog.getByRole('heading', { name: 'Produto atualizado da lojinha' })).toBeVisible();
  await expect(desktopDialog.getByLabel('Nome ou tema para personalização:')).toHaveValue('Tema persiste');
  await expect(page.getByTestId('fixture-state')).toHaveText('close:0;added:');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileDialog = page.getByRole('dialog');
  await expect(mobileDialog).toBeVisible();
  await expect(mobileDialog.getByLabel('Nome ou tema para personalização:')).toHaveValue('Tema persiste');
  await mobileDialog.getByRole('button', { name: 'Adicionar à Sacola' }).click();
  await expect(page.getByTestId('fixture-state')).toHaveText('close:0;added:preview-other-product:Tema persiste');
});

test('Escape, copiar e compartilhar usam o produto atual', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let dialog = await openPreview(page);
  await page.evaluate(() => window.dispatchEvent(new Event('preview:change-product')));
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Produto atualizado da lojinha' })).toBeVisible();

  const shareLink = dialog.getByRole('link', { name: 'Compartilhar Produto atualizado da lojinha no WhatsApp' });
  await expect(shareLink).toHaveAttribute('href', /preview-other-product/);
  await dialog.getByRole('button', { name: 'Copiar link do produto' }).click();
  await expect.poll(() => page.evaluate(() => window.__previewClipboardValue)).toContain('preview-other-product');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('voltar do histórico fecha o diálogo uma única vez', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPreview(page);
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('PublicCatalog real integra rota, Voltar, X e adição à sacola sem reabrir a prévia', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await stubPublicCatalogApi(page);
  await page.goto(PUBLIC_CATALOG_FIXTURE);

  const openPreview = page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' });
  await expect(openPreview).toBeVisible();
  await openPreview.click();
  await expect(page).toHaveURL(/\/loja\/caderno-de-teste-da-rota--preview-route-product$/);
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Caderno de teste da rota' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openPreview.click();
  await page.getByRole('button', { name: 'Fechar prévia' }).click();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openPreview.click();
  await page.getByRole('button', { name: 'Adicionar à Sacola' }).click();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByText('Sacola de Encomendas', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

test('PublicCatalog real preserva a rota base e o histórico em /catalogo e no root do subdomínio', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubPublicCatalogApi(page);

  for (const [base, expectedBasePath] of [['catalogo', '/catalogo'], ['root', '/']] as const) {
    await page.goto(`${PUBLIC_CATALOG_FIXTURE}?base=${base}`);
    const openPreview = page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' });
    await expect(openPreview).toBeVisible();
    await openPreview.click();
    await expect(page).toHaveURL(new RegExp(`${expectedBasePath === '/' ? '' : expectedBasePath}/caderno-de-teste-da-rota--preview-route-product$`));
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${expectedBasePath === '/' ? '/?$' : `${expectedBasePath}$`}`));
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await openPreview.click();
    await page.getByRole('button', { name: 'Fechar prévia' }).click();
    await expect(new URL(page.url()).pathname).toBe(expectedBasePath);
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(new URL(page.url()).pathname).toBe(expectedBasePath);
  }
});

test('voltar do histórico fecha o drawer após troca desktop para mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPreview(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('Escape fecha o drawer mobile uma única vez', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPreview(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('clique no backdrop fecha o preview uma única vez', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPreview(page);
  await page.locator('[data-slot="dialog-overlay"]').click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('X mobile fecha apenas o drawer aberto', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPreview(page);
  await dialog.getByRole('button', { name: 'Fechar prévia' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('fixture-state')).toHaveText('close:1;added:');
});

test('produto sem personalização e pedidos online desativados mantém consulta direta', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPreview(page);
  await page.evaluate(() => window.dispatchEvent(new Event('preview:change-basic-product')));
  await expect(dialog.getByRole('heading', { name: 'Produto sem personalização' })).toBeVisible();
  await expect(dialog.getByLabel('Nome ou tema para personalização:')).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event('preview:disable-online-orders')));
  await expect(dialog.getByRole('link', { name: 'Consultar no WhatsApp' })).toHaveAttribute('href', /wa\.me/);
  await expect(dialog.getByRole('button', { name: 'Adicionar à Sacola' })).toHaveCount(0);
});

test('paisagem estreita conserva rolagem, safe-area no CTA e caminho de falha do copiar', async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 });
  const dialog = await openPreview(page);
  await expect(dialog.getByRole('button', { name: 'Fechar prévia' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Adicionar à Sacola' })).toBeVisible();
  const closeBox = await dialog.getByRole('button', { name: 'Fechar prévia' }).boundingBox();
  expect(closeBox).not.toBeNull();
  expect(closeBox!.x).toBeGreaterThanOrEqual(0);
  expect(closeBox!.y).toBeGreaterThanOrEqual(0);
  expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(667);
  await expect.poll(async () => {
    const box = await dialog.getByRole('button', { name: 'Fechar prévia' }).boundingBox();
    return box ? box.y + box.height : Number.POSITIVE_INFINITY;
  }).toBeLessThanOrEqual(375);

  const safeAreaPadding = await dialog.getByRole('button', { name: 'Adicionar à Sacola' })
    .evaluate((element) => element.parentElement?.className ?? '');
  expect(safeAreaPadding).toContain('env(safe-area-inset-bottom)');

  await page.evaluate(() => { window.__previewRejectClipboard = true; });
  await dialog.getByRole('button', { name: 'Copiar link do produto' }).click();
  await expect(page.getByText('Não foi possível copiar o link.')).toBeVisible();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Adicionar à Sacola' }).scrollIntoViewIfNeeded();
  const cta = dialog.getByRole('button', { name: 'Adicionar à Sacola' });
  await expect(cta).toBeVisible();
  const ctaBox = await cta.boundingBox();
  expect(ctaBox).not.toBeNull();
  expect(ctaBox!.x).toBeGreaterThanOrEqual(0);
  expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(375);
  const bottomPadding = await cta.evaluate((element) => Number.parseFloat(getComputedStyle(element.parentElement!).paddingBottom));
  expect(bottomPadding).toBeGreaterThanOrEqual(16);
});
