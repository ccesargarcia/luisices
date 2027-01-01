import { expect, test } from '@playwright/test';

const FIXTURE = '/tests/viewport/catalog-product-preview.fixture.html';
const PUBLIC_CATALOG_FIXTURE = '/tests/viewport/catalog-product-preview-public-catalog.fixture.html';
const BANNER_CAROUSEL_FIXTURE = '/tests/viewport/banner-carousel.fixture.html';
const STORE_BANNER_UPLOAD_FIXTURE = '/tests/viewport/store-banner-upload.fixture.html';
const PUBLIC_TEST_PRODUCT = {
  id: 'preview-route-product',
  name: 'Caderno de teste da rota',
  category: 'Papelaria artesanal',
  price: 84.5,
  description: 'Produto real renderizado por PublicCatalog.',
  leadTimeDays: 5,
  imageUrl: 'https://example.com/caderno.jpg',
  images: [
    { id: 'cover', url: 'https://example.com/caderno.jpg' },
    { id: 'details', url: 'https://example.com/caderno-detail.jpg' },
  ],
  isCustomizable: true,
  active: true,
};

async function stubPublicCatalogApi(
  page: import('@playwright/test').Page,
  products = [PUBLIC_TEST_PRODUCT],
) {
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      products,
      storefrontSettings: {
        storePublished: true,
        catalogStoreMode: 'cart',
        featureFlags: { enableOnlineOrders: true },
        businessName: 'Luisices',
        whatsappPhone: '5511999999999',
      },
    }),
  }));
}

test('PublicCatalog conserva placeholder neutro para foto ausente e quebrada na prévia e sacola', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const productName = 'Caderno de teste da rota';
  const placeholderLabel = `Imagem indisponível: ${productName}`;

  for (const imageUrl of [undefined, 'https://cdn.example.test/broken-product.webp']) {
    const product = { ...PUBLIC_TEST_PRODUCT, imageUrl, images: imageUrl ? [{ id: 'cover', url: imageUrl }] : [] };
    if (!imageUrl) delete (product as Partial<typeof PUBLIC_TEST_PRODUCT>).imageUrl;
    await stubPublicCatalogApi(page, [product as typeof PUBLIC_TEST_PRODUCT]);
    if (imageUrl) await page.route(imageUrl, (route) => route.abort());
    await page.goto(PUBLIC_CATALOG_FIXTURE);

    await expect(page.getByRole('img', { name: placeholderLabel })).toHaveCount(1);
    await page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' }).click();
    const preview = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: productName }) });
    if (imageUrl) {
      await expect(preview.getByRole('img', { name: 'Não foi possível carregar a foto 1 de 1' })).toBeVisible();
    } else {
      await expect(preview.getByRole('img', { name: 'Este produto ainda não tem fotos' })).toBeVisible();
    }
    await expect(page.locator('img[src*="images.unsplash.com"]')).toHaveCount(0);

    await preview.getByRole('button', { name: 'Adicionar à Sacola' }).click();
    const cart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
    await expect(cart.getByRole('img', { name: placeholderLabel })).toBeVisible();
    await expect(cart.locator('img[src*="images.unsplash.com"]')).toHaveCount(0);
    await cart.getByRole('button', { name: 'Fechar sacola' }).click();
  }
});

test('PublicCatalog não importa serviços Firebase administrativos no fluxo público', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubPublicCatalogApi(page);
  const requestedUrls: string[] = [];
  page.on('request', (request) => requestedUrls.push(request.url()));

  await page.goto(PUBLIC_CATALOG_FIXTURE);
  await expect(page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' })).toBeVisible();
  await expect.poll(() => requestedUrls.some((url) => url.includes('firebasePublicCatalog'))).toBe(true);

  expect(requestedUrls.filter((url) => /recharts|firebase\/(auth|storage|database|functions|analytics|performance)/i.test(url))).toEqual([]);
});

test('checkout importa o serviço tardio e registra o pedido depois de usar Firestore público', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await stubPublicCatalogApi(page, [{ ...PUBLIC_TEST_PRODUCT, isCustomizable: false }]);
  const orderRequests: string[] = [];
  await page.route('**/submitPublicCatalogOrder', (route) => {
    orderRequests.push(route.request().url());
    return route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ result: { orderId: 'order-late-import', orderCode: 'LJ-TEST', subtotal: 84.5, totalItems: 1 } }),
    });
  });

  await page.goto(PUBLIC_CATALOG_FIXTURE);
  await page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota' }).click();
  const cart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cart).toBeVisible();
  await cart.getByRole('button', { name: 'Confirmar & Enviar Pedido no WhatsApp' }).click();

  await expect.poll(() => orderRequests.length).toBe(1);
  await expect(page.getByText('Pedido #LJ-TEST')).toBeVisible();
});

test('cache legado de catálogo e sacola remove URL Unsplash quando a API pública falha', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    const product = {
      ...{
        id: 'legacy-product',
        name: 'Caderno legado',
        category: 'Papelaria artesanal',
        price: 44,
        description: 'Produto vindo do cache antigo',
        leadTimeDays: 5,
        isCustomizable: false,
        active: true,
      },
      imageUrl: 'https://images.unsplash.com/photo-legacy-stock-image',
    };
    localStorage.setItem('luisices_public_catalog_products_v2', JSON.stringify({ version: 2, savedAt: Date.now(), products: [product] }));
    localStorage.setItem('luisices_catalog_cart', JSON.stringify([{ id: 'legacy-cart-item', quantity: 1, product }]));
  });
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.abort());
  await page.goto(PUBLIC_CATALOG_FIXTURE);

  await expect(page.getByRole('img', { name: 'Imagem indisponível: Caderno legado' })).toBeVisible();
  await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
  const cart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cart.getByRole('img', { name: 'Imagem indisponível: Caderno legado' })).toBeVisible();
  await expect(page.locator('img[src*="images.unsplash.com"]')).toHaveCount(0);
});

test('descarta o cache v1 que não registra a revisão da galeria', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('luisices_public_catalog_products_v1', JSON.stringify({
      savedAt: Date.now(),
      products: [{
        id: 'legacy-product', name: 'Caderno removido', category: 'Papelaria artesanal', price: 44,
        imageUrl: 'https://cdn.example/removida.webp',
        images: [{ id: 'old-photo', url: 'https://cdn.example/removida.webp' }],
      }],
    }));
  });
  await page.route(/\/api\/public-catalog-products(?:\?.*)?$/, (route) => route.abort());
  await page.goto(PUBLIC_CATALOG_FIXTURE);

  await expect.poll(() => page.evaluate(() => localStorage.getItem('luisices_public_catalog_products_v1'))).toBeNull();
  await expect(page.getByRole('heading', { name: 'Caderno removido' })).toHaveCount(0);
});

async function openPreview(page: import('@playwright/test').Page) {
  await page.goto(FIXTURE);
  await page.getByRole('button', { name: 'Abrir prévia' }).click();
  return page.getByRole('dialog');
}

test('desktop move o foco para a prévia e restaura no acionador ao fechar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(FIXTURE);
  const trigger = page.getByRole('button', { name: 'Abrir prévia' });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

  await dialog.getByRole('button', { name: 'Fechar prévia' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => trigger.evaluate((element) => document.activeElement === element)).toBe(true);
});

test('desktop mantém Tab e Shift+Tab dentro da prévia aberta por teclado', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(FIXTURE);
  const trigger = page.getByRole('button', { name: 'Abrir prévia' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

  const tabbables = dialog.locator('button:visible:not([disabled]), a:visible[href], [tabindex="0"]:visible, input:visible:not([disabled]), select:visible:not([disabled]), textarea:visible:not([disabled])');
  const first = tabbables.first();
  const last = tabbables.last();
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => last.evaluate((element) => document.activeElement === element)).toBe(true);
  await page.keyboard.press('Tab');
  await expect.poll(() => first.evaluate((element) => document.activeElement === element)).toBe(true);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => trigger.evaluate((element) => document.activeElement === element)).toBe(true);
});

test('mobile abre a prévia sem focar o campo de personalização', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPreview(page);
  const activeElementIsTextInput = await page.evaluate(() => {
    const element = document.activeElement;
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
  });
  expect(activeElementIsTextInput).toBe(false);
  await expect(dialog).toBeVisible();
});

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
  const details = dialog.getByTestId('catalog-preview-details');
  await expect.poll(() => details.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  await expect.poll(() => details.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  // O CTA permanece visível; somente a coluna de detalhes precisa rolar.
  const cta = dialog.getByRole('button', { name: 'Adicionar à Sacola' });
  const ctaBox = await cta.boundingBox();
  const dialogBox = await dialog.boundingBox();
  expect(ctaBox).not.toBeNull();
  expect(dialogBox).not.toBeNull();
  expect(ctaBox!.y).toBeGreaterThanOrEqual(dialogBox!.y);
  expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height);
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

test('desktop preserva o layout de produção: foto coberta, detalhes roláveis e CTA na mesma superfície', async ({ page }) => {
  await page.route('https://example.com/caderno.jpg', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="pink"/></svg>',
  }));
  await page.setViewportSize({ width: 1440, height: 720 });
  const dialog = await openPreview(page);
  const productImage = dialog.getByRole('img', {
    name: 'Caderno artesanal personalizado com descrição extensa',
  });
  const addButton = dialog.getByRole('button', { name: 'Adicionar à Sacola' });
  const details = dialog.getByTestId('catalog-preview-details');

  await expect.poll(() => productImage.evaluate((image) => getComputedStyle(image).objectFit)).toBe('cover');
  await expect.poll(() => dialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.height <= window.innerHeight * 0.85 + 1;
  })).toBe(true);
  await expect.poll(() => details.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  await expect.poll(() => details.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect.poll(() => addButton.evaluate((button) => {
    const modalColor = getComputedStyle(button.closest('[role="dialog"]')!).backgroundColor;
    const actionsColor = getComputedStyle(button.parentElement!).backgroundColor;
    return actionsColor === modalColor;
  })).toBe(true);

  await dialog.getByRole('button', { name: 'Fechar prévia' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileDialog = await openPreview(page);
  const mobileImage = mobileDialog.getByRole('img', {
    name: 'Caderno artesanal personalizado com descrição extensa',
  });
  await expect.poll(() => mobileImage.evaluate((image) => getComputedStyle(image).objectFit)).toBe('cover');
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
  await openPreview.focus();
  await openPreview.click();
  await expect(page).toHaveURL(/\/loja\/caderno-de-teste-da-rota--preview-route-product$/);
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Caderno de teste da rota' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => openPreview.evaluate((element) => document.activeElement === element)).toBe(true);

  await openPreview.click();
  await page.getByRole('button', { name: 'Fechar prévia' }).click();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => openPreview.evaluate((element) => document.activeElement === element)).toBe(true);
  await page.goBack();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openPreview.click();
  await page.getByRole('button', { name: 'Adicionar à Sacola' }).click();
  await expect(page).toHaveURL(/\/loja$/);
  const cartDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartDialog).toBeVisible();

  await cartDialog.getByPlaceholder('Ex: Preciso receber até dia 20 para o aniversário...').fill('Manter minhas observações');
  await page.goBack();
  await expect(page).toHaveURL(/\/loja$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
  const reopenedCart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(reopenedCart).toBeVisible();
  await expect(reopenedCart.getByText('1 item adicionado')).toBeVisible();
  await expect(reopenedCart.getByPlaceholder('Ex: Preciso receber até dia 20 para o aniversário...')).toHaveValue('Manter minhas observações');

  await reopenedCart.getByRole('button', { name: 'Limpar sacola' }).click();
  const clearDialog = page.getByRole('alertdialog');
  await expect(clearDialog).toBeVisible();
  await page.goBack();
  await expect(clearDialog).toHaveCount(0);
  await expect(reopenedCart).toBeVisible();
  await expect(reopenedCart.getByText('1 item adicionado')).toBeVisible();
  await expect(reopenedCart.getByPlaceholder('Ex: Preciso receber até dia 20 para o aniversário...')).toHaveValue('Manter minhas observações');

  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/loja$/);

  await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
  const cartAfterBack = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartAfterBack).toBeVisible();
  await cartAfterBack.getByRole('button', { name: 'Limpar sacola' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Limpar sacola' }).click();
  await expect(cartAfterBack.getByText('Sua sacola está vazia.')).toBeVisible();
  await cartAfterBack.getByRole('button', { name: 'Fechar sacola' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sacola de Encomendas' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/loja$/);
});

test('PublicCatalog real restaura foco em todos os fechamentos no mobile e desktop', async ({ page }) => {
  await stubPublicCatalogApi(page);

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const closeMethod of ['X', 'Escape', 'backdrop', 'Voltar'] as const) {
      await page.goto(PUBLIC_CATALOG_FIXTURE);
      const trigger = page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' });
      await trigger.focus();
      await trigger.click();
      const preview = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Caderno de teste da rota' }) });
      await expect(preview).toBeVisible();

      if (closeMethod === 'X') {
        await preview.getByRole('button', { name: 'Fechar prévia' }).click();
      } else if (closeMethod === 'Escape') {
        await page.keyboard.press('Escape');
      } else if (closeMethod === 'backdrop') {
        await page.mouse.click(2, 2);
      } else {
        await page.goBack();
      }

      await expect(preview).toBeHidden();
      await expect.poll(() => trigger.evaluate((element) => document.activeElement === element)).toBe(true);
    }
  }
});

test('Adicionar à sacola mantém o foco na sacola quando ela já foi carregada', async ({ page }) => {
  await stubPublicCatalogApi(page);

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(PUBLIC_CATALOG_FIXTURE);

    const cartTrigger = page.getByRole('button', { name: 'Abrir sacola de encomendas' });
    await cartTrigger.click();
    const initialCart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
    await expect(initialCart).toBeVisible();
    await initialCart.getByRole('button', { name: 'Fechar sacola' }).click();
    await expect(initialCart).toHaveCount(0);

    await page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' }).click();
    const preview = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Caderno de teste da rota' }) });
    await preview.getByRole('button', { name: 'Adicionar à Sacola' }).click();

    const openedCart = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
    await expect(openedCart).toBeVisible();
    await expect.poll(() => openedCart.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
});

test('Lojinha mostra contador no card e carrossel tocável na prévia sem overflow mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.route('https://example.com/caderno*.jpg', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480" viewBox="0 0 320 480"><rect width="320" height="480" fill="pink"/></svg>',
  }));
  await stubPublicCatalogApi(page);
  await page.goto(PUBLIC_CATALOG_FIXTURE);

  await expect(page.getByRole('button', { name: /2 fotos/ }).first()).toBeVisible();
  const openPreview = page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' });
  await openPreview.click();
  const dialog = page.getByRole('dialog');
  const carousel = dialog.getByRole('region', { name: 'Fotos de Caderno de teste da rota' });
  await expect(carousel).toBeVisible();
  await expect(dialog.getByText('1 de 2')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Ver próxima foto' })).toBeVisible();

  const nextButton = dialog.getByRole('button', { name: 'Ver próxima foto' });
  const targetBox = await nextButton.boundingBox();
  expect(targetBox).not.toBeNull();
  expect(Math.round(targetBox!.width * 100) / 100).toBeGreaterThanOrEqual(44);
  expect(Math.round(targetBox!.height * 100) / 100).toBeGreaterThanOrEqual(44);
  await nextButton.click();
  await expect(dialog.getByText('2 de 2')).toBeVisible();
  await expect(carousel.locator('img')).toHaveAttribute('src', 'https://example.com/caderno-detail.jpg');

  await carousel.evaluate((element) => {
    const first = new Touch({ identifier: 1, target: element, clientX: 90, clientY: 120 });
    const last = new Touch({ identifier: 1, target: element, clientX: 280, clientY: 125 });
    element.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [first], targetTouches: [first] }));
    element.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [last], touches: [], targetTouches: [] }));
  });
  await expect(dialog.getByText('1 de 2')).toBeVisible();
  const hasHorizontalOverflow = await dialog.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);
});

test('BannerCarousel mantém a arte livre no mobile e controles acessíveis no desktop', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=3`);
  const carousel = page.locator('[aria-roledescription="carousel"]');
  const media = page.locator('[data-slot="banner-media"]');
  const indicators = page.locator('[data-slot="banner-indicators"]');
  await expect(carousel).toBeVisible();
  await expect(carousel).toHaveAttribute('role', 'group');
  await expect(page.getByRole('button', { name: 'Banner anterior' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Próximo banner' })).toBeHidden();
  await expect(indicators).toBeVisible();
  const firstIndicatorBox = await indicators.getByRole('button', { name: 'Ir para o banner 1' }).boundingBox();
  expect(firstIndicatorBox).not.toBeNull();
  expect(firstIndicatorBox!.width).toBeGreaterThanOrEqual(44);
  expect(firstIndicatorBox!.height).toBeGreaterThanOrEqual(44);

  const mediaBox = await media.boundingBox();
  const indicatorsBox = await indicators.boundingBox();
  expect(mediaBox).not.toBeNull();
  expect(indicatorsBox).not.toBeNull();
  expect(indicatorsBox!.y).toBeGreaterThanOrEqual(mediaBox!.y + mediaBox!.height);
  await indicators.getByRole('button', { name: 'Ir para o banner 3' }).click();
  await expect(indicators.getByRole('button', { name: 'Ir para o banner 3' })).toHaveAttribute('aria-current', 'true');

  await media.evaluate((element) => {
    const start = new Touch({ identifier: 1, target: element, clientX: 300, clientY: 100 });
    const end = new Touch({ identifier: 1, target: element, clientX: 100, clientY: 100 });
    element.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], targetTouches: [start] }));
    element.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [end], targetTouches: [end] }));
    element.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [end], touches: [], targetTouches: [] }));
  });
  await expect(indicators.getByRole('button', { name: 'Ir para o banner 1' })).toHaveAttribute('aria-current', 'true');
  await page.context().route('https://example.com/banner-1', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<title>Destino do banner</title>',
  }));
  const [bannerPopup] = await Promise.all([
    page.waitForEvent('popup'),
    media.locator('a[href$="banner-1"]').click(),
  ]);
  await expect(bannerPopup).toHaveURL('https://example.com/banner-1');
  await bannerPopup.close();

  await indicators.getByRole('button', { name: 'Ir para o banner 1' }).evaluate((element) => (element as HTMLElement).blur());
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(1, 1);
  const previous = page.getByRole('button', { name: 'Banner anterior' });
  await expect(previous).toHaveCSS('opacity', '0');
  await expect(previous).toHaveCSS('pointer-events', 'none');
  const landscapeMediaBox = await media.boundingBox();
  const landscapeIndicatorsBox = await indicators.boundingBox();
  expect(landscapeMediaBox).not.toBeNull();
  expect(landscapeIndicatorsBox).not.toBeNull();
  expect(landscapeIndicatorsBox!.y).toBeGreaterThanOrEqual(landscapeMediaBox!.y + landscapeMediaBox!.height);

  await page.setViewportSize({ width: 700, height: 900 });
  await expect(previous).toBeHidden();

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(previous).toHaveCSS('opacity', '0');
  await expect(previous).toHaveCSS('pointer-events', 'none');

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(previous).toBeVisible();
  const desktopArrowBox = await previous.boundingBox();
  expect(desktopArrowBox).not.toBeNull();
  expect(desktopArrowBox!.width).toBeGreaterThanOrEqual(44);
  expect(desktopArrowBox!.height).toBeGreaterThanOrEqual(44);
  await expect(previous).toHaveCSS('opacity', '0');
  await carousel.hover();
  await expect(previous).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await expect(previous).toHaveCSS('opacity', '0');
  await media.locator('a[href$="banner-1"]').focus();
  await page.keyboard.press('Tab');
  await expect(previous).toBeFocused();
  await expect(previous).toHaveCSS('opacity', '1');
});

test('BannerCarousel escolhe variante mobile e preserva a arte integral sem recorte', async ({ page }) => {
  await page.route('https://example.com/banner-*-mobile.webp', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><rect width="800" height="200" fill="pink"/></svg>',
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1`);
  const image = page.getByRole('img', { name: 'Banner 1' });
  const media = page.locator('[data-slot="banner-media"]');
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('currentSrc', 'https://example.com/banner-1-mobile.webp');
  await expect(image).toHaveCSS('object-fit', 'contain');
  await expect(media).toHaveCSS('background-image', 'none');
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth / element.naturalHeight)).toBe(4);

  await page.setViewportSize({ width: 639, height: 844 });
  await expect(image).toHaveJSProperty('currentSrc', 'https://example.com/banner-1-mobile.webp');

  await page.setViewportSize({ width: 640, height: 844 });
  expect(await image.evaluate((element: HTMLImageElement) => element.currentSrc.startsWith('data:image/svg+xml,'))).toBe(true);
  await expect(image).toHaveCSS('object-fit', 'contain');

  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await image.evaluate((element: HTMLImageElement) => element.currentSrc.startsWith('data:image/svg+xml,'))).toBe(true);
  await expect(image).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth / element.naturalHeight)).toBe(4);
});

test('BannerCarousel não aplica gradiente próprio ao contêiner público', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const ratio of [3, 4]) {
      await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1&legacy=true&ratio=${ratio}`);
      const image = page.getByRole('img', { name: 'Banner 1' });
      const media = page.locator('[data-slot="banner-media"]');
      await expect(image).toBeVisible();
      await expect(image).toHaveCSS('object-fit', 'contain');
      await expect(media).toHaveCSS('background-image', 'none');
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth / element.naturalHeight)).toBe(ratio);
    }
  }
});

test('BannerCarousel mantém moldura 3:1 estável e preenche letterbox com a própria arte', async ({ page }) => {
  await page.route('https://example.com/banner-*.svg', async (route) => {
    await page.waitForTimeout(120);
    const ratio = Number(route.request().url().match(/-(3|4)\.svg$/)?.[1] || 3);
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${ratio * 300}" height="300" viewBox="0 0 ${ratio * 300} 300"><rect width="${ratio * 300}" height="300" fill="${ratio === 3 ? 'hotpink' : 'darkblue'}"/><text x="${ratio * 150}" y="160" text-anchor="middle" font-size="48">Banner ${ratio}:1</text></svg>`,
    });
  });

  for (const width of [390, 640, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const ratio of [3, 4]) {
      await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1&legacy=true&external=true&ratio=${ratio}`, { waitUntil: 'domcontentloaded' });
      const media = page.locator('[data-slot="banner-media"]');
      const image = media.getByRole('img', { name: 'Banner 1' });
      await expect(image).toBeVisible();
      const initialHeight = await media.evaluate((element) => element.getBoundingClientRect().height);
      await expect(media.locator('[data-slot="banner-title"]')).toBeVisible();
      await expect(media.locator('[data-slot="banner-title"]')).toHaveCSS('z-index', '20');
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(ratio * 300);
      const geometry = await media.evaluate((element) => {
        const frame = element.getBoundingClientRect();
        const sharp = element.querySelector('picture img:not([alt=""])')!;
        const backdrop = element.querySelector('[data-slot="banner-backdrop"] img')!;
        return {
          frameRatio: frame.width / frame.height,
          frameHeight: frame.height,
          objectFit: getComputedStyle(sharp).objectFit,
          backdropFit: getComputedStyle(backdrop).objectFit,
          sameSource: (sharp as HTMLImageElement).currentSrc === (backdrop as HTMLImageElement).currentSrc,
          backdropBlur: getComputedStyle(backdrop).filter,
        };
      });
      expect(geometry.frameRatio).toBeCloseTo(3, 1);
      expect(Math.abs(geometry.frameHeight - initialHeight)).toBeLessThan(0.1);
      expect(geometry.objectFit).toBe('contain');
      expect(geometry.backdropFit).toBe('cover');
      expect(geometry.sameSource).toBe(true);
      expect(geometry.backdropBlur).not.toBe('none');
    }
  }

  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/banner-2-4.svg')) requests.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=2&legacy=true&external=true&ratios=3,4&autoplay=true&interval=2`, { waitUntil: 'domcontentloaded' });
  const media = page.locator('[data-slot="banner-media"]');
  const initialHeight = await media.evaluate((element) => element.getBoundingClientRect().height);
  await page.evaluate(() => {
    const media = document.querySelector('[data-slot="banner-media"]')!;
    (window as any).__bannerTransitionStarted = 0;
    media.addEventListener('transitionrun', (event) => {
      if ((event as TransitionEvent).propertyName === 'opacity') {
        (window as any).__bannerTransitionStarted = performance.now();
      }
    }, true);
  });
  const secondIndicator = page.getByRole('button', { name: 'Ir para o banner 2' });
  await expect(secondIndicator).toHaveAttribute('aria-current', 'true', { timeout: 5000 });
  await page.waitForFunction(() => (window as any).__bannerTransitionStarted > 0);
  await page.waitForFunction(() => {
    const started = (window as any).__bannerTransitionStarted as number;
    const elapsed = performance.now() - started;
    return elapsed >= 250 && elapsed <= 550;
  });
  const slideOpacities = await media.locator(':scope > a').evaluateAll((slides) => slides.map((slide) => Number(getComputedStyle(slide).opacity)));
  expect(slideOpacities).toHaveLength(2);
  expect(slideOpacities.every((opacity) => opacity > 0 && opacity < 1)).toBe(true);
  const activeSlide = media.locator(':scope > a[aria-hidden="false"]');
  await expect(activeSlide.locator('[data-slot="banner-backdrop"] img')).toHaveCount(1);
  await expect(activeSlide.locator('picture img[alt="Banner 2"]')).toHaveCount(1);
  const slideSources = await activeSlide.locator('img').evaluateAll((images) => images.map((image) => (image as HTMLImageElement).currentSrc));
  expect(slideSources).toHaveLength(2);
  expect(slideSources[0]).toBe(slideSources[1]);
  expect(requests.filter((url) => url.endsWith('/banner-2-4.svg'))).toHaveLength(1);
  expect(await media.evaluate((element) => element.getBoundingClientRect().height)).toBeCloseTo(initialHeight, 1);

  await page.route('https://example.com/banner-1-4.svg', (route) => route.abort());
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1&legacy=true&external=true&ratio=4`);
  const failedMedia = page.locator('[data-slot="banner-media"]');
  const failedImage = failedMedia.getByRole('img', { name: 'Banner 1' });
  await expect.poll(() => failedImage.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth === 0)).toBe(true);
  await expect(failedMedia).toHaveClass(/bg-muted/);
  await expect(failedMedia).toHaveCSS('background-image', 'none');
  await expect(failedMedia).toHaveCSS('aspect-ratio', '3 / 1');

  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1&legacy=true&ratio=4&stable=false&fill=false`);
  const fixedPreview = page.locator('[data-slot="banner-media"]');
  await expect.poll(async () => fixedPreview.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.width / box.height;
  })).toBeCloseTo(3.2, 1);
  await expect(fixedPreview.locator('[data-slot="banner-title"]')).toBeVisible();
  await expect(fixedPreview.locator('[data-slot="banner-title"]')).toHaveCSS('z-index', '20');
  await expect(fixedPreview.locator('[data-slot="banner-backdrop"]')).toHaveCount(0);
});

test('BannerCarousel mantém banners legados sem mobileImageUrl e usa variante em cada slide mobile', async ({ page }) => {
  await page.route('https://example.com/banner-*-mobile.webp', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><rect width="800" height="200" fill="pink"/></svg>',
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=3`);
  const firstImage = page.getByRole('img', { name: 'Banner 1' });
  await expect(firstImage).toHaveJSProperty('currentSrc', 'https://example.com/banner-1-mobile.webp');

  await page.getByRole('button', { name: 'Ir para o banner 2' }).click();
  const secondImage = page.getByRole('img', { name: 'Banner 2' });
  await expect(secondImage).toHaveJSProperty('currentSrc', 'https://example.com/banner-2-mobile.webp');

  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await secondImage.evaluate((element: HTMLImageElement) => element.currentSrc.startsWith('data:image/svg+xml,'))).toBe(true);
  await expect(secondImage).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => secondImage.evaluate((element: HTMLImageElement) => element.naturalWidth / element.naturalHeight)).toBe(4);

  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1&legacy=true`);
  const legacyImage = page.getByRole('img', { name: 'Banner 1' });
  await expect(legacyImage).toBeVisible();
  expect(await legacyImage.evaluate((element: HTMLImageElement) => element.currentSrc.startsWith('data:image/svg+xml,'))).toBe(true);
  await expect(page.locator('picture source')).toHaveCount(0);
});

test('StoreIdentityTab bloqueia reabrir o seletor de arquivo durante upload de banner', async ({ page }) => {
  await page.goto(STORE_BANNER_UPLOAD_FIXTURE);
  await expect(page.getByText(/Banners Rotativos & Vitrine/)).toBeVisible();
  const input = page.locator('#store-banner-upload-multi');
  await input.setInputFiles({ name: 'banner.webp', mimeType: 'image/webp', buffer: Buffer.from('banner') });

  await expect(page.getByTestId('upload-count')).toHaveText('1');
  await expect(input).toBeDisabled();
  await expect(page.getByText('Enviando banner...')).toBeVisible();
  const saveButton = page.getByRole('button', { name: 'Salvar todas as configurações' });
  await expect(saveButton).toBeDisabled();
  await saveButton.evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.getByTestId('save-count')).toHaveText('0');
});

test('StoreIdentityTab salva a legenda do segundo banner e mantém após recarregar', async ({ page }) => {
  await page.goto(STORE_BANNER_UPLOAD_FIXTURE);
  const title = page.getByLabel('Legenda / Título do banner 2');
  await title.fill('Volta às Aulas');
  await page.getByRole('button', { name: '10s' }).click();
  await page.getByRole('switch', { name: 'Rotação Automática' }).click();

  await page.getByRole('button', { name: 'Salvar legenda e link do banner 2' }).click();
  await expect(page.getByTestId('metadata-saving')).toHaveText('true');
  await expect(title).toBeDisabled();
  await expect(page.locator('#store-banner-upload-multi')).toBeDisabled();
  const globalSaveButton = page.getByRole('button', { name: 'Salvando' });
  await expect(globalSaveButton).toBeDisabled();
  await expect(page.getByTitle('Subir posição (exibir antes)').nth(1)).toBeDisabled();
  await expect(page.getByTitle('Remover este banner').nth(1)).toBeDisabled();
  await expect(page.getByTestId('persisted-banner-title')).toHaveText('Volta às Aulas');
  await expect(page.getByTestId('banner-rotation-draft')).toHaveText('10|false');
  await expect(title).toBeEnabled();

  await page.getByRole('button', { name: 'Simular recarga' }).click();
  await expect(title).toHaveValue('Volta às Aulas');
});

test('PublicCatalog fecha a sacola por Escape/backdrop e preserva a rota base', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubPublicCatalogApi(page);
  await page.goto(PUBLIC_CATALOG_FIXTURE);

  await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sacola de Encomendas' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/loja$/);

  const cartTrigger = page.getByRole('button', { name: 'Abrir sacola de encomendas' });
  await cartTrigger.focus();
  await cartTrigger.click();
  const cartDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartDialog).toBeVisible();
  await cartDialog.locator('xpath=..').locator('div.absolute.inset-0').click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/loja$/);
});

test('PublicCatalog mobile restaura o foco no acionador da sacola ao usar Voltar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubPublicCatalogApi(page);
  await page.goto(PUBLIC_CATALOG_FIXTURE);
  const trigger = page.getByRole('button', { name: 'Abrir sacola de encomendas' });
  await trigger.focus();
  await trigger.click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sacola de Encomendas' })).toBeVisible();

  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => trigger.evaluate((element) => document.activeElement === element)).toBe(true);
});

test('PublicCatalog mobile restaura o foco no acionador do produto após fechar pelo backdrop', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubPublicCatalogApi(page);
  await page.goto(PUBLIC_CATALOG_FIXTURE);
  const trigger = page.getByRole('button', { name: 'Adicionar à Sacola: Caderno de teste da rota, personalizar' });
  await trigger.focus();
  await trigger.click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Caderno de teste da rota' })).toBeVisible();

  await page.locator('[data-slot="drawer-overlay"]').click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/loja$/);
  await expect.poll(() => trigger.evaluate((element) => document.activeElement === element)).toBe(true);
});

test('Voltar mantém a sacola durante envio e libera a camada quando o envio termina', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tests/viewport/catalog-cart-drawer.fixture.html');
  const cartDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartDialog).toBeVisible();
  await cartDialog.getByRole('button', { name: 'Confirmar & Enviar Pedido no WhatsApp' }).click();
  await expect(cartDialog.getByText('Registrando e abrindo WhatsApp...')).toBeVisible();

  await page.goBack();
  await expect(cartDialog).toBeVisible();
  await expect(cartDialog.getByText('Registrando e abrindo WhatsApp...')).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('fixture:finish-order')));
  await expect(cartDialog.getByRole('button', { name: 'Confirmar & Enviar Pedido no WhatsApp' })).toBeEnabled();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Voltar fecha o sucesso do pedido antes da sacola que continua aberta', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tests/viewport/catalog-cart-drawer.fixture.html');
  const cartDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartDialog).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('fixture:show-success')));
  const successDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Pedido Enviado com Sucesso!' }) });
  await expect(successDialog).toBeVisible();

  await page.goBack();
  await expect(successDialog).toHaveCount(0);
  await expect(cartDialog).toBeVisible();

  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Concluir pedido remove os sentinels do sucesso e da sacola sem Back vazio', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.goto('/tests/viewport/catalog-cart-drawer.fixture.html');
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sacola de Encomendas' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:show-success')));
  const successDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Pedido Enviado com Sucesso!' }) });
  await expect(successDialog).toBeVisible();

  await successDialog.getByRole('button', { name: 'Concluir e Limpar Sacola' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

test('X do sucesso volta à sacola sem sentinel fantasma', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.goto('/tests/viewport/catalog-cart-drawer.fixture.html');
  const cartDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Sacola de Encomendas' }) });
  await expect(cartDialog).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:show-success')));
  const successDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Pedido Enviado com Sucesso!' }) });
  await expect(successDialog).toBeVisible();

  await successDialog.getByRole('button', { name: 'Fechar' }).click();
  await expect(successDialog).toHaveCount(0);
  await expect(cartDialog).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/catalog-cart-drawer\.fixture\.html$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

test('BannerCarousel preserva ausência de controles com zero, um banner ou controles desativados', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=0`);
  await expect(page.locator('[aria-roledescription="carousel"]')).toHaveCount(0);

  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=1`);
  await expect(page.getByRole('button', { name: 'Banner anterior' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Próximo banner' })).toHaveCount(0);
  await expect(page.locator('[data-slot="banner-indicators"]')).toHaveCount(0);

  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=3&controls=false`);
  await expect(page.getByRole('button', { name: 'Banner anterior' })).toHaveCount(0);
  await expect(page.locator('[data-slot="banner-indicators"]')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BANNER_CAROUSEL_FIXTURE}?count=8`);
  const indicators = page.locator('[data-slot="banner-indicators"]');
  const lastIndicator = indicators.getByRole('button', { name: 'Ir para o banner 8' });
  const lastIndicatorBox = await lastIndicator.boundingBox();
  expect(lastIndicatorBox).not.toBeNull();
  expect(lastIndicatorBox!.width).toBeGreaterThanOrEqual(44);
  expect(lastIndicatorBox!.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);

  await page.setViewportSize({ width: 320, height: 720 });
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 320);
  const indicatorStripBox = await indicators.boundingBox();
  expect(indicatorStripBox).not.toBeNull();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touchY = indicatorStripBox!.y + indicatorStripBox!.height / 2;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ id: 1, x: indicatorStripBox!.x + indicatorStripBox!.width - 12, y: touchY, radiusX: 1, radiusY: 1, force: 1 }],
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ id: 1, x: indicatorStripBox!.x + 32, y: touchY, radiusX: 1, radiusY: 1, force: 1 }],
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => indicators.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect(indicators.getByRole('button', { name: 'Ir para o banner 1' })).toHaveAttribute('aria-current', 'true');
  const scrollState = await indicators.evaluate((element) => ({
    scrollLeft: element.scrollLeft,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scrollState.scrollLeft).toBeGreaterThan(0);
  expect(scrollState.scrollWidth).toBeGreaterThan(scrollState.clientWidth);
  const narrowLastIndicatorBox = await lastIndicator.boundingBox();
  expect(narrowLastIndicatorBox).not.toBeNull();
  expect(narrowLastIndicatorBox!.width).toBeGreaterThanOrEqual(44);
  expect(narrowLastIndicatorBox!.height).toBeGreaterThanOrEqual(44);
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

    await page.getByRole('button', { name: 'Abrir sacola de encomendas' }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sacola de Encomendas' })).toBeVisible();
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
