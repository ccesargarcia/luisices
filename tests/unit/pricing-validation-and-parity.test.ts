import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import {
  calculateRecipePricing,
  validatePricingPercentages,
} from '../../src/app/utils/pricingCalculations';

const require = createRequire(import.meta.url);
const backendPricing = require('../../functions/ai/pricing/pricingCalculator.js');

const baseItem = {
  name: 'Tag teste',
  unit: 'unidade' as const,
  unitCost: 51.94,
  quantityUsed: 1,
  totalCost: 51.94,
};

const zeroTime = {
  items: [baseItem],
  wasteMarginPercent: 0,
  laborMode: 'time' as const,
  productionTimeMinutes: 0,
  setupTimeMinutes: 0,
};

describe('Frente A — P0-3 e P2-6: Validação estrita e paridade frontend/backend', () => {
  it('bloqueia margem 95% + taxa 5% = 100% (sem clamp silencioso) no frontend e no backend', () => {
    expect(() =>
      calculateRecipePricing({
        ...zeroTime,
        pricingMethod: 'margin_on_sale',
        profitMarginPercent: 95,
        paymentFeePercent: 5,
      })
    ).toThrow(/100%/);

    expect(() =>
      backendPricing.calculateRecipePricing({
        ...zeroTime,
        pricingMethod: 'margin_on_sale',
        profitMarginPercent: 95,
        paymentFeePercent: 5,
      })
    ).toThrow(/100%/);
  });

  it('bloqueia soma > 100%, valores negativos, NaN e texto inválido no frontend e backend', () => {
    const invalidCases: Array<{ method?: 'margin_on_sale' | 'markup_on_cost'; fee: any; margin: any }> = [
      { method: 'margin_on_sale', fee: 10, margin: 95 },
      { method: 'margin_on_sale', fee: -1, margin: 30 },
      { method: 'margin_on_sale', fee: 5, margin: -10 },
      { method: 'margin_on_sale', fee: Number.NaN, margin: 30 },
      { method: 'margin_on_sale', fee: 5, margin: Number.NaN },
      { method: 'margin_on_sale', fee: 'abc', margin: 30 },
      { method: 'margin_on_sale', fee: 5, margin: '' },
      { method: 'markup_on_cost', fee: 100, margin: 30 },
      { method: 'markup_on_cost', fee: 5, margin: -5 },
    ];

    for (const tc of invalidCases) {
      expect(() =>
        validatePricingPercentages({
          pricingMethod: tc.method,
          paymentFeePercent: tc.fee,
          profitMarginPercent: tc.margin,
        })
      ).toThrow();

      expect(() =>
        backendPricing.calculateRecipePricing({
          ...zeroTime,
          pricingMethod: tc.method,
          paymentFeePercent: tc.fee,
          profitMarginPercent: tc.margin,
        })
      ).toThrow();
    }
  });

  it('permite zero (0% margem e 0% taxa) retornando preço exatamente igual ao custo', () => {
    const front = calculateRecipePricing({
      ...zeroTime,
      pricingMethod: 'margin_on_sale',
      profitMarginPercent: 0,
      paymentFeePercent: 0,
    });
    const back = backendPricing.calculateRecipePricing({
      ...zeroTime,
      pricingMethod: 'margin_on_sale',
      profitMarginPercent: 0,
      paymentFeePercent: 0,
    });

    expect(front.suggestedUnitPrice).toBeCloseTo(51.94, 2);
    expect(back.suggestedUnitPrice).toBeCloseTo(51.94, 2);
    expect(front.netProfitAmount).toBeCloseTo(0, 2);
  });

  it('permite limite válido 99,9% (divisor 0.001) sem aplicar clamp de 0.02', () => {
    const front = calculateRecipePricing({
      ...zeroTime,
      items: [{ ...baseItem, unitCost: 10, totalCost: 10 }],
      pricingMethod: 'margin_on_sale',
      profitMarginPercent: 95,
      paymentFeePercent: 4.9,
    });
    const back = backendPricing.calculateRecipePricing({
      ...zeroTime,
      items: [{ ...baseItem, unitCost: 10, totalCost: 10 }],
      pricingMethod: 'margin_on_sale',
      profitMarginPercent: 95,
      paymentFeePercent: 4.9,
    });

    // 10 / (1 - 0.999) = 10000 (com clamp antigo de 0.02 daria apenas 500)
    expect(front.suggestedUnitPrice).toBeCloseTo(10000, 1);
    expect(back.suggestedUnitPrice).toBeCloseTo(10000, 1);
  });

  it('P2-6 referência: custo R$ 51,94 + markup 30% + taxa 5% => preço R$ 71,08 e margem efetiva ~21,9%', () => {
    const front = calculateRecipePricing({
      ...zeroTime,
      pricingMethod: 'markup_on_cost',
      profitMarginPercent: 30,
      paymentFeePercent: 5,
    });
    const back = backendPricing.calculateRecipePricing({
      ...zeroTime,
      pricingMethod: 'markup_on_cost',
      profitMarginPercent: 30,
      paymentFeePercent: 5,
    });

    expect(front.suggestedUnitPrice).toBeCloseTo(71.08, 2);
    expect(back.suggestedUnitPrice).toBeCloseTo(71.08, 2);
    expect(front.netProfitPercent).toBeCloseTo(21.92, 1);
    expect(back.netProfitPercent).toBeCloseTo(21.92, 1);
  });
});
