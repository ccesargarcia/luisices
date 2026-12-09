import { describe, expect, it, vi } from 'vitest';

const { AiToolsExecutor } = require('../../functions/ai/tools');
const { AiDataRepositories } = require('../../functions/ai/repositories');

describe('MCP Onda 3: precificação', () => {
  it('não consulta custos privados de pricingSettings para funcionários', async () => {
    const getPricingSettings = vi.fn(async () => ({ desiredSalary: 12000 }));
    const tools = new AiToolsExecutor({ getPricingSettings });
    const result = await tools.executePricingEstimate({}, {
      uid: 'employee', role: 'funcionario', isEmployee: true, isUser: false, isAdmin: false,
    });
    expect(getPricingSettings).not.toHaveBeenCalled();
    expect(result.inputs.desiredSalary).toMatchObject({ value: 3000, source: 'default' });
  });

  it('bloqueia leitura de pricingSettings pelo repositório Admin SDK para funcionários', async () => {
    const doc = vi.fn();
    const repos = new AiDataRepositories({ doc });
    await expect(repos.getPricingSettings({ uid: 'employee', role: 'funcionario', isEmployee: true })).resolves.toBeNull();
    expect(doc).not.toHaveBeenCalled();
  });

  it('aplica taxa explícita sem presumir taxa a partir do método', async () => {
    const tools = new AiToolsExecutor({ getPricingSettings: async () => ({ defaultPaymentFeePercent: 4.5 }) });
    const args = { productName: 'Teste', quantity: 1, pricingMode: 'markup', markupPercent: 0, items: [{ name: 'Papel', quantity: 1, unitCost: 10 }], laborTimeMinutes: 0, hourlyRate: 0, paymentMethod: 'cartao' };
    const configured = await tools.executeCalculateArtisanPricing(args, { uid: 'u' });
    const explicit = await tools.executeCalculateArtisanPricing({ ...args, paymentFeePercent: 10 }, { uid: 'u' });
    expect(configured.paymentFeePercent).toBe(4.5);
    expect(explicit.paymentFeePercent).toBe(10);
    expect(explicit.suggestedTotalPrice).toBeGreaterThan(configured.suggestedTotalPrice);
    expect(explicit.paymentFeeSource).toBe('argument');
  });

  it('grava item com formato do frontend e calcula custos', async () => {
    let saved: any;
    const db = { collection: () => ({ add: vi.fn(async (data) => { saved = data; return { id: 'r1' }; }) }), doc: () => ({ get: async () => ({ exists: false }) }) };
    const repos = new AiDataRepositories(db);
    await repos.savePricingRecipe({ uid: 'u' }, { productName: 'Papel', items: [{ supplyName: 'Folha', quantity: 2, unitCost: 1.5, unit: 'folha', piecesPerSheet: 4 }], wasteMarginPercent: 0, laborMode: 'time', productionTimeMinutes: 0, setupTimeMinutes: 0, paymentFeePercent: 0, profitMarginPercent: 0 });
    expect(saved.items[0]).toMatchObject({ name: 'Folha', quantityUsed: 2, unit: 'folha', totalCost: 3, piecesPerSheet: 4 });
    expect(saved.materialsCost).toBe(3);
    expect(saved.suggestedUnitPrice).toBe(3);
  });

  it('lista os dados de compra e estoque sem abandonar escopo', async () => {
    const db = { collection: () => ({ where: () => ({ limit: () => ({ get: async () => ({ docs: [{ id: 's1', data: () => ({ userId: 'u', name: 'Papel', supplier: 'Loja', unit: 'folha', unitCost: 2, purchasePrice: 20, packageQuantity: 10, currentStock: 2, minStock: 3, needsReorder: true }) }] }) }) }) }) };
    const repos = new AiDataRepositories(db);
    expect(await repos.getSupplies({ uid: 'u' })).toMatchObject([{ supplier: 'Loja', purchasePrice: 20, packageQuantity: 10, currentStock: 2, minStock: 3, needsReorder: true }]);
  });
});

it('preserva modelo parcial e lê configuração dentro da transação', async () => {
  const modelRef = { id: 'r1' };
  const settingsRef = { id: 'settings' };
  const transaction = {
    get: vi.fn(async (ref) => ref === settingsRef
      ? { exists: true, data: () => ({ defaultPaymentFeePercent: 4.5 }) }
      : { exists: true, data: () => ({ userId: 'u', productName: 'Original', pricingMethod: 'markup_on_cost', profitMarginPercent: 0, wasteMarginPercent: 0, paymentFeePercent: 0, items: [{ name: 'Papel', unit: 'folha', unitCost: 2, quantityUsed: 2, totalCost: 4 }] }) }),
    set: vi.fn(),
  };
  const db = { collection: () => ({ doc: () => modelRef }), doc: () => settingsRef };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'u' }, { modelId: 'r1', paymentFeePercent: 0, isKit: true, kitComponents: [{ recipeId: 'r2', recipeName: 'Caixa', quantity: 1, unitCost: 4, suggestedUnitPrice: 8 }] }, { transaction });
  expect(transaction.get).toHaveBeenCalledWith(settingsRef);
  expect(transaction.set).toHaveBeenCalledWith(modelRef, expect.objectContaining({ productName: 'Original', isKit: true, materialsCost: 4, suggestedUnitPrice: 4, kitComponents: expect.any(Array) }), { merge: true });
});

it('recalcula receita de funcionário sem ler pricingSettings pelo acesso transacional Admin SDK', async () => {
  const modelRef = { id: 'employee-recipe' };
  const settingsRef = { id: 'employee-settings' };
  const transaction = {
    get: vi.fn(async (ref) => ref === settingsRef
      ? { exists: true, data: () => ({ desiredSalary: 15000 }) }
      : { exists: true, data: () => ({
          userId: 'employee', productName: 'Papel', pricingMethod: 'markup_on_cost',
          profitMarginPercent: 0, wasteMarginPercent: 0, paymentFeePercent: 0,
          items: [{ name: 'Papel', unit: 'folha', unitCost: 10, quantityUsed: 1, totalCost: 10 }],
        }) }),
    set: vi.fn(),
  };
  const db = { collection: () => ({ doc: () => modelRef }), doc: () => settingsRef };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'employee', role: 'funcionario', isEmployee: true }, { modelId: modelRef.id }, { transaction });
  expect(transaction.get).toHaveBeenCalledTimes(1);
  expect(transaction.get).not.toHaveBeenCalledWith(settingsRef);
});

it('preserva percentual proporcional e custos ao atualizar parcialmente uma receita', async () => {
  const modelRef = { id: 'r-proportional' };
  const settingsRef = { id: 'settings' };
  const transaction = {
    get: vi.fn(async (ref) => ref === settingsRef
      ? { exists: true, data: () => ({}) }
      : { exists: true, data: () => ({
          userId: 'u', productName: 'Convite', pricingMethod: 'markup_on_cost', profitMarginPercent: 0,
          laborMode: 'proportional', proportionalPercent: 25, wasteMarginPercent: 0, paymentFeePercent: 0,
          items: [{ name: 'Papel', unit: 'folha', unitCost: 10, quantityUsed: 1, totalCost: 10 }],
        }) }),
    set: vi.fn(),
  };
  const db = { collection: () => ({ doc: () => modelRef }), doc: () => settingsRef };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'u' }, { modelId: 'r-proportional', category: 'Convites' }, { transaction });
  expect(transaction.set).toHaveBeenCalledWith(modelRef, expect.objectContaining({
    laborMode: 'proportional', proportionalPercent: 25, laborCost: 2.5, totalUnitCost: 12.5,
  }), { merge: true });
});

it('usa e persiste perdas e taxa padrão quando os percentuais são omitidos', async () => {
  let saved: any;
  const db = {
    collection: () => ({ add: async (data) => { saved = data; return { id: 'r-defaults' }; } }),
    doc: () => ({ get: async () => ({ exists: true, data: () => ({ defaultWasteMarginPercent: 10, defaultPaymentFeePercent: 5 }) }) }),
  };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'u' }, {
    productName: 'Papel', pricingMethod: 'markup_on_cost', profitMarginPercent: 0,
    items: [{ supplyName: 'Folha', quantity: 1, unitCost: 10 }], laborMode: 'time', productionTimeMinutes: 0, setupTimeMinutes: 0,
  });
  expect(saved).toMatchObject({ wasteMarginPercent: 10, paymentFeePercent: 5, materialsCostWithWaste: 11, suggestedUnitPrice: 11.58 });
});

it('normaliza itens legados antes de recalcular edição parcial', async () => {
  const modelRef = { id: 'r-legacy' };
  const settingsRef = { id: 'settings' };
  const transaction = {
    get: vi.fn(async (ref) => ref === settingsRef
      ? { exists: true, data: () => ({ defaultWasteMarginPercent: 0, defaultPaymentFeePercent: 0 }) }
      : { exists: true, data: () => ({
          userId: 'u', productName: 'Papel', pricingMethod: 'markup_on_cost', profitMarginPercent: 0,
          wasteMarginPercent: 0, paymentFeePercent: 0, items: [{ supplyName: 'Folha', quantity: 2, unitCost: 5 }],
        }) }),
    set: vi.fn(),
  };
  const db = { collection: () => ({ doc: () => modelRef }), doc: () => settingsRef };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'u' }, { modelId: 'r-legacy', category: 'Papelaria' }, { transaction });
  expect(transaction.set).toHaveBeenCalledWith(modelRef, expect.objectContaining({
    items: [expect.objectContaining({ name: 'Folha', quantityUsed: 2, unitCost: 5, totalCost: 10 })],
    materialsCost: 10, suggestedUnitPrice: 10,
  }), { merge: true });
});

it('mantém custo fracionário de insumo sem arredondar cada linha para centavos', async () => {
  let saved: any;
  const db = { collection: () => ({ add: async (data) => { saved = data; return { id: 'r1' }; } }), doc: () => ({ get: async () => ({ exists: false }) }) };
  const repos = new AiDataRepositories(db);
  await repos.savePricingRecipe({ uid: 'u' }, { productName: 'Etiquetas', items: [{ supplyName: 'Papel', quantity: 0.5, unitCost: 0.015 }], profitMarginPercent: 0, paymentFeePercent: 0, wasteMarginPercent: 0, productionTimeMinutes: 0 });
  expect(saved.items[0].totalCost).toBe(0.0075);
  expect(saved.materialsCost).toBe(0.01);
});
