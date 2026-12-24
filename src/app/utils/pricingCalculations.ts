import {
  StudioPricingSettings,
  RecipeItem,
  BatchTier,
} from '../types';

export const DEFAULT_PRICING_SETTINGS: Omit<StudioPricingSettings, 'userId'> = {
  desiredSalary: 3000,
  workingDaysPerMonth: 20,
  workingHoursPerDay: 6,
  monthlyFixedExpenses: {
    rent: 0,
    electricity: 120,
    internet: 100,
    meiTax: 75,
    softwareSubscriptions: 45,
    otherFixedExpenses: 50,
  },
  defaultWasteMarginPercent: 10,
  defaultPaymentFeePercent: 4.5,
  defaultProfitMarginPercent: 50,
};

export interface HourlyRateBreakdown {
  monthlyHours: number;
  totalFixedExpenses: number;
  salaryPerHour: number;
  fixedCostPerHour: number;
  hourlyRate: number;
  minuteRate: number;
}

/**
 * Calcula o valor da hora e do minuto de operação do ateliê
 */
export function calculateHourlyRate(
  settings: Partial<StudioPricingSettings> = {}
): HourlyRateBreakdown {
  const configuredOrDefault = (value: unknown, fallback: number) =>
    value !== undefined && value !== null && Number.isFinite(Number(value))
      ? Math.max(0, Number(value))
      : fallback;
  const desiredSalary = configuredOrDefault(settings.desiredSalary, DEFAULT_PRICING_SETTINGS.desiredSalary);
  const days = configuredOrDefault(settings.workingDaysPerMonth, DEFAULT_PRICING_SETTINGS.workingDaysPerMonth);
  const hoursPerDay = configuredOrDefault(settings.workingHoursPerDay, DEFAULT_PRICING_SETTINGS.workingHoursPerDay);

  const monthlyHours = Math.max(1, days * hoursPerDay);

  const fixed = settings.monthlyFixedExpenses || DEFAULT_PRICING_SETTINGS.monthlyFixedExpenses;
  const totalFixedExpenses =
    (Number(fixed.rent) || 0) +
    (Number(fixed.electricity) || 0) +
    (Number(fixed.internet) || 0) +
    (Number(fixed.meiTax) || 0) +
    (Number(fixed.softwareSubscriptions) || 0) +
    (Number(fixed.otherFixedExpenses) || 0);

  const salaryPerHour = desiredSalary / monthlyHours;
  const fixedCostPerHour = totalFixedExpenses / monthlyHours;
  const hourlyRate = salaryPerHour + fixedCostPerHour;
  const minuteRate = hourlyRate / 60;

  return {
    monthlyHours,
    totalFixedExpenses,
    salaryPerHour,
    fixedCostPerHour,
    hourlyRate,
    minuteRate,
  };
}

export interface PricingCalculationResult {
  materialsCost: number;
  wasteMarginPercent: number;
  wasteAmount: number;
  materialsCostWithWaste: number;
  laborMode: 'time' | 'proportional';
  productionTimeMinutes: number;
  setupTimeMinutes: number;
  totalLaborMinutes: number;
  hourlyRateApplied: number;
  minuteRateApplied: number;
  proportionalPercent: number;
  laborCost: number;
  setupCost: number;
  equivalentMinutesCovered: number;
  fixedCostsShare: number;
  totalUnitCost: number;
  breakevenPrice: number;
  pricingMethod: 'margin_on_sale' | 'markup_on_cost';
  paymentFeePercent: number;
  paymentFeeAmount: number;
  profitMarginPercent: number;
  suggestedUnitPrice: number;
  effectivePrice: number;
  netProfitAmount: number;
  netProfitPercent: number;
  markupMultiplier: number;
  maxDiscountPercent: number;
  batchTiers: BatchTier[];
}

export interface CalculateRecipeParams {
  items: RecipeItem[];
  wasteMarginPercent?: number;
  laborMode?: 'time' | 'proportional';
  productionTimeMinutes?: number;
  setupTimeMinutes?: number;
  proportionalPercent?: number;
  paymentFeePercent?: number;
  profitMarginPercent?: number;
  pricingMethod?: 'margin_on_sale' | 'markup_on_cost';
  manualUnitPrice?: number;
  settings?: Partial<StudioPricingSettings>;
}

function parseStrictNonNegativePercent(value: unknown, label: string): number {
  if (typeof value === 'string' && value.trim() === '') {
    throw new Error(`${label} deve ser um número válido.`);
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`${label} deve ser um número válido.`);
  }
  if (num < 0) {
    throw new Error(`${label} não pode ser negativo(a).`);
  }
  return num;
}

/**
 * Valida taxas e margem/markup antes do cálculo ou salvamento.
 * Bloqueia explicitamente margem + taxa >= 100% no método margem sobre venda (sem clamp silencioso).
 */
export function validatePricingPercentages(params: {
  pricingMethod?: 'margin_on_sale' | 'markup_on_cost';
  paymentFeePercent: unknown;
  profitMarginPercent: unknown;
}): { safeFeePercent: number; safeProfitPercent: number } {
  const pricingMethod = params.pricingMethod ?? 'margin_on_sale';
  const safeFeePercent = parseStrictNonNegativePercent(params.paymentFeePercent, 'A taxa de venda');
  const safeProfitPercent = parseStrictNonNegativePercent(
    params.profitMarginPercent,
    pricingMethod === 'markup_on_cost' ? 'O markup sobre custo' : 'A margem sobre venda'
  );

  if (safeFeePercent >= 100) {
    throw new Error(`A taxa de venda (${safeFeePercent}%) deve ser inferior a 100%.`);
  }

  if (pricingMethod === 'margin_on_sale') {
    const totalDeductionsPercent = safeFeePercent + safeProfitPercent;
    if (totalDeductionsPercent >= 100) {
      throw new Error(
        `A soma da margem sobre venda (${safeProfitPercent}%) e das taxas (${safeFeePercent}%) atingiu ${totalDeductionsPercent.toFixed(1)}%. Deve ser inferior a 100%.`
      );
    }
  }

  return { safeFeePercent, safeProfitPercent };
}

/**
 * Calcula a precificação detalhada de um produto de papelaria personalizada
 * com base nos insumos, rendimento de folha, tempo de setup por encomenda,
 * montagem unitária, taxas e margem real.
 */
export function calculateRecipePricing(
  params: CalculateRecipeParams
): PricingCalculationResult {
  const {
    items = [],
    wasteMarginPercent = params.settings?.defaultWasteMarginPercent ?? DEFAULT_PRICING_SETTINGS.defaultWasteMarginPercent,
    laborMode = 'time',
    productionTimeMinutes = 20,
    setupTimeMinutes = 0,
    proportionalPercent = 100,
    paymentFeePercent = params.settings?.defaultPaymentFeePercent ?? DEFAULT_PRICING_SETTINGS.defaultPaymentFeePercent,
    profitMarginPercent = params.settings?.defaultProfitMarginPercent ?? DEFAULT_PRICING_SETTINGS.defaultProfitMarginPercent,
    pricingMethod = 'margin_on_sale',
    settings = {},
  } = params;

  const { safeFeePercent, safeProfitPercent } = validatePricingPercentages({
    pricingMethod,
    paymentFeePercent,
    profitMarginPercent,
  });

  const safeWastePercent = Math.max(0, Number(wasteMarginPercent) || 0);
  const safeSetupMinutes = Math.max(0, Number(setupTimeMinutes) || 0);
  const safeProdMinutes = Math.max(0, Number(productionTimeMinutes) || 0);
  const safeProportionalPercent = Math.max(0, Number(proportionalPercent) || 0);

  const rates = calculateHourlyRate(settings);

  // 1. Custo dos materiais diretos (com suporte a rendimento de folhas inteiras se configurado)
  const materialsCost = items.reduce((acc, item) => {
    let cost = 0;
    if (item.piecesPerSheet && item.piecesPerSheet > 0 && item.useSheetRounding) {
      // Para 1 unidade avulsa, consome pelo menos 1 folha inteira
      const sheetsNeeded = Math.ceil(1 / item.piecesPerSheet);
      cost = (Number(item.unitCost) || 0) * sheetsNeeded;
    } else {
      cost = item.totalCost !== undefined && item.totalCost !== null && Number.isFinite(Number(item.totalCost))
        ? Number(item.totalCost)
        : (Number(item.unitCost) || 0) * (Number(item.quantityUsed) || 0);
    }
    return acc + Math.max(0, cost);
  }, 0);

  // Perda de materiais (margem de erro de corte/impressão)
  const wasteAmount = materialsCost * (safeWastePercent / 100);
  const materialsCostWithWaste = materialsCost + wasteAmount;

  // 2. Custo de mão de obra (Setup da encomenda + Produção por peça)
  const setupMinutesNum = safeSetupMinutes;
  const prodMinutesNum = safeProdMinutes;
  const totalLaborMinutes = setupMinutesNum + prodMinutesNum;

  const setupCost = setupMinutesNum * rates.minuteRate;
  let unitLaborCost = 0;
  let laborCost = 0;
  let equivalentMinutesCovered = 0;

  if (laborMode === 'time') {
    unitLaborCost = prodMinutesNum * rates.minuteRate;
    laborCost = unitLaborCost + setupCost;
    equivalentMinutesCovered = totalLaborMinutes;
  } else {
    laborCost = materialsCost * (safeProportionalPercent / 100);
    equivalentMinutesCovered = rates.minuteRate > 0 ? Math.round(laborCost / rates.minuteRate) : 0;
  }

  // Rateio de custos fixos embutidos
  const fixedCostsShare = laborMode === 'time'
    ? totalLaborMinutes * (rates.fixedCostPerHour / 60)
    : laborCost * (rates.fixedCostPerHour / (rates.hourlyRate || 1));

  // 3. Custo Base Unitário (CPV)
  const totalUnitCost = materialsCostWithWaste + laborCost;

  // 4. Preço de Ponto de Equilíbrio (Custo Total + Taxas de Venda, Lucro Zero)
  const feeDecimal = safeFeePercent / 100;
  const breakevenPrice = totalUnitCost / (1 - feeDecimal);

  // 5. Formação do Preço Sugerido
  let suggestedUnitPrice = 0;

  if (pricingMethod === 'markup_on_cost') {
    // Markup multiplicador sobre o custo: Custo * (1 + Markup) / (1 - Taxa)
    const costWithMarkup = totalUnitCost * (1 + safeProfitPercent / 100);
    suggestedUnitPrice = costWithMarkup / (1 - feeDecimal);
  } else {
    // Margem sobre a Venda (Divisor): Preço = Custo / (1 - (Taxas + Margem))
    const totalDeductionsPercent = safeFeePercent + safeProfitPercent;
    const divisor = 1 - totalDeductionsPercent / 100;
    suggestedUnitPrice = totalUnitCost / divisor;
  }

  const effectivePrice = params.manualUnitPrice && params.manualUnitPrice > 0
    ? params.manualUnitPrice
    : suggestedUnitPrice;

  const paymentFeeAmount = effectivePrice * feeDecimal;
  // Lucro líquido real (pode ser negativo em caso de preço abaixo do custo/taxas)
  const netProfitAmount = effectivePrice - totalUnitCost - paymentFeeAmount;
  const netProfitPercent = effectivePrice > 0 ? (netProfitAmount / effectivePrice) * 100 : 0;
  const markupMultiplier = totalUnitCost > 0 ? effectivePrice / totalUnitCost : 0;

  // Desconto comercial máximo que pode ser concedido sem gerar prejuízo
  const maxDiscountPercent = suggestedUnitPrice > breakevenPrice && suggestedUnitPrice > 0
    ? Math.max(0, ((suggestedUnitPrice - breakevenPrice) / suggestedUnitPrice) * 100)
    : 0;

  // 6. Simulador de Lotes (Economia de escala real por diluição de setup e tiragem)
  const quantities = [1, 10, 20, 30, 50, 100];

  const batchTiers: BatchTier[] = quantities.map((qty) => {
    // Diluição do setup entre as unidades do lote + curva de aprendizado na montagem
    let batchUnitLabor = 0;
    if (laborMode === 'time') {
      const setupPerUnit = setupMinutesNum / qty;
      // Ganho de agilidade na produção em série (até 20% de redução na montagem repetitiva a partir de 20 un)
      const seriesEfficiency = qty === 1 ? 1 : Math.max(0.8, 1 - (Math.log10(qty) * 0.1));
      const assemblyMinutesPerUnit = prodMinutesNum * seriesEfficiency;
      batchUnitLabor = (setupPerUnit + assemblyMinutesPerUnit) * rates.minuteRate;
    } else {
      const scaleDiscount = qty === 1 ? 0 : Math.min(25, (qty / 100) * 25);
      batchUnitLabor = laborCost * (1 - scaleDiscount / 100);
    }

    // Rendimento real de materiais no lote
    let batchMaterialCostUnit = 0;
    items.forEach((item) => {
      if (item.piecesPerSheet && item.piecesPerSheet > 0 && item.useSheetRounding) {
        const sheetsNeeded = Math.ceil(qty / item.piecesPerSheet);
        const itemBatchUnitCost = ((Number(item.unitCost) || 0) * sheetsNeeded) / qty;
        batchMaterialCostUnit += itemBatchUnitCost;
      } else {
        const unitItemCost = item.totalCost !== undefined && item.totalCost !== null && Number.isFinite(Number(item.totalCost))
          ? Number(item.totalCost)
          : (Number(item.unitCost) || 0) * (Number(item.quantityUsed) || 0);
        batchMaterialCostUnit += Math.max(0, unitItemCost);
      }
    });

    const batchMaterialWithWaste = batchMaterialCostUnit * (1 + safeWastePercent / 100);
    const batchUnitCost = batchMaterialWithWaste + batchUnitLabor;

    let batchUnitPrice = 0;
    if (pricingMethod === 'markup_on_cost') {
      const costWithMarkup = batchUnitCost * (1 + safeProfitPercent / 100);
      batchUnitPrice = costWithMarkup / (1 - feeDecimal);
    } else {
      const totalDeductionsPercent = safeFeePercent + safeProfitPercent;
      const divisor = 1 - totalDeductionsPercent / 100;
      batchUnitPrice = batchUnitCost / divisor;
    }

    const roundedUnitPrice = Math.round(batchUnitPrice * 100) / 100;
    const batchTotalPrice = Math.round(roundedUnitPrice * qty * 100) / 100;
    const batchTotalCost = Math.round(batchUnitCost * qty * 100) / 100;
    const batchTotalFees = Math.round(batchTotalPrice * feeDecimal * 100) / 100;
    const batchTotalProfit = Math.round((batchTotalPrice - batchTotalCost - batchTotalFees) * 100) / 100;

    return {
      quantity: qty,
      scaleDiscountPercent: qty === 1 || suggestedUnitPrice <= 0 ? 0 : Math.max(0, Math.round((1 - (roundedUnitPrice / suggestedUnitPrice)) * 100)),
      unitCost: Math.round(batchUnitCost * 100) / 100,
      unitPrice: roundedUnitPrice,
      totalPrice: batchTotalPrice,
      totalProfit: batchTotalProfit,
    };
  });

  return {
    materialsCost: Math.round(materialsCost * 100) / 100,
    wasteMarginPercent: safeWastePercent,
    wasteAmount: Math.round(wasteAmount * 100) / 100,
    materialsCostWithWaste: Math.round(materialsCostWithWaste * 100) / 100,
    laborMode,
    productionTimeMinutes: prodMinutesNum,
    setupTimeMinutes: setupMinutesNum,
    totalLaborMinutes,
    hourlyRateApplied: Math.round(rates.hourlyRate * 100) / 100,
    minuteRateApplied: Math.round(rates.minuteRate * 100) / 100,
    proportionalPercent: safeProportionalPercent,
    laborCost: Math.round(laborCost * 100) / 100,
    setupCost: Math.round(setupCost * 100) / 100,
    equivalentMinutesCovered,
    fixedCostsShare: Math.round(fixedCostsShare * 100) / 100,
    totalUnitCost: Math.round(totalUnitCost * 100) / 100,
    breakevenPrice: Math.round(breakevenPrice * 100) / 100,
    pricingMethod,
    paymentFeePercent: safeFeePercent,
    paymentFeeAmount: Math.round(paymentFeeAmount * 100) / 100,
    profitMarginPercent: safeProfitPercent,
    suggestedUnitPrice: Math.round(suggestedUnitPrice * 100) / 100,
    effectivePrice: Math.round(effectivePrice * 100) / 100,
    netProfitAmount: Math.round(netProfitAmount * 100) / 100,
    netProfitPercent: Math.round(netProfitPercent * 10) / 10,
    markupMultiplier: Math.round(markupMultiplier * 100) / 100,
    maxDiscountPercent: Math.round(maxDiscountPercent * 10) / 10,
    batchTiers,
  };
}
