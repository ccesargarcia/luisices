import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './utils/auth.util';

/**
 * Testes E2E da Agenda Semanal
 * Cobre carregamento do calendário, navegação de semanas e filtros de status
 */

test.beforeEach(async ({ page }) => {
  await ensureAuthenticated(page);
});

test.describe('Agenda Semanal', () => {
  test('deve carregar agenda semanal com controles de navegação', async ({ page }) => {
    await page.goto('/agenda');
    await page.waitForLoadState('domcontentloaded');

    // 1. Validar container principal e título
    const main = page.locator('main').first();
    await expect(main).toBeVisible({ timeout: 10000 });

    const heading = page.getByRole('heading', { name: /Agenda Semanal/i }).first();
    await expect(heading).toBeVisible({ timeout: 5000 });

    // 2. Validar controles de semana (anterior, próxima)
    const prevWeekBtn = page.getByRole('button', { name: /Semana anterior/i }).first();
    const nextWeekBtn = page.getByRole('button', { name: /Próxima semana/i }).first();
    await expect(prevWeekBtn).toBeVisible({ timeout: 5000 });
    await expect(nextWeekBtn).toBeVisible({ timeout: 5000 });

    // 3. Testar navegação de semana: avançar e voltar
    await nextWeekBtn.click();
    await page.waitForTimeout(300);

    // Botão "Hoje" deve aparecer quando não estamos na semana atual
    const todayBtn = page.getByRole('button', { name: /Hoje/i }).first();
    await expect(todayBtn).toBeVisible({ timeout: 5000 });

    // Clicar em "Hoje" para retornar
    await todayBtn.click();
    await page.waitForTimeout(300);
  });

  test('deve exibir filtros de status e resumo operacional', async ({ page }) => {
    await page.goto('/agenda');
    await page.waitForLoadState('domcontentloaded');

    // 1. Validar barra de resumo
    await expect(page.getByText(/entrega/i).first()).toBeVisible({ timeout: 5000 });

    // 2. Validar botão de filtro "Todos"
    const allFilterBtn = page.getByRole('button', { name: /Todos/i }).first();
    await expect(allFilterBtn).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('combobox', { name: 'Filtrar agenda por tag' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Visualização da agenda' })).toBeVisible();

    // 3. Clicar no filtro
    await allFilterBtn.click();
    await page.waitForTimeout(300);
  });

  test('mantém cartões legíveis abaixo de 1280px e exibe grade semanal completa acima de 1280px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto('/agenda');

    await page.getByRole('heading', { name: /Agenda Semanal/i }).first().waitFor();
    const board = page.locator('.calendar-horizontal-scrollbar').first();
    await expect(board).toBeVisible();

    const firstDayCard = board.locator(':scope > div > [data-slot="card"]').first();
    const cardWidth = await firstDayCard.evaluate((element) => element.getBoundingClientRect().width);
    const hasHorizontalOverflow = await board.evaluate((element) => element.scrollWidth > element.clientWidth);

    expect(cardWidth).toBeGreaterThanOrEqual(280);
    expect(hasHorizontalOverflow).toBe(true);

    await page.getByRole('button', { name: 'Apenas o dia' }).click();
    await expect(board).toBeHidden();
    await expect(page.locator('[data-slot="card"]').filter({ has: page.getByText(/entrega agendada|entregas agendadas/) }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Semana', exact: true }).click();
    await expect(board).toBeVisible();

    await page.setViewportSize({ width: 1365, height: 900 });
    const fullWidthGrid = page.locator('div.xl\\:grid-cols-7').first();
    await expect(fullWidthGrid).toBeVisible();
    const dayCardsCount = await fullWidthGrid.locator(':scope > [data-slot="card"]').count();
    const hasOverflowOnDesktop = await fullWidthGrid.evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(dayCardsCount).toBe(7);
    expect(hasOverflowOnDesktop).toBe(false);
  });

  test('não inicia arraste se o mouse foi liberado fora do quadro semanal', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/agenda');

    await page.getByRole('heading', { name: /Agenda Semanal/i }).first().waitFor();
    await page.getByRole('button', { name: 'Semana', exact: true }).click();

    const board = page.locator('.calendar-horizontal-scrollbar').first();
    await expect(board).toBeVisible();
    const bounds = await board.boundingBox();
    expect(bounds).not.toBeNull();
    if (!bounds) return;

    const startX = bounds.x + 24;
    const startY = bounds.y + 24;
    const initialScrollLeft = await board.evaluate((element) => element.scrollLeft);

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 2, bounds.y + bounds.height + 24);
    await page.mouse.up();
    await page.mouse.move(startX + 32, startY);

    await expect.poll(() => board.evaluate((element) => element.scrollLeft)).toBe(initialScrollLeft);
  });
});
