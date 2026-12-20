import { describe, expect, it } from 'vitest';
import { parseDecimalMoneyInput } from '../../src/app/utils/parseDecimalMoneyInput';

describe('parseDecimalMoneyInput', () => {
  it.each([
    ['25,50', 25.5],
    ['25.50', 25.5],
    ['0', 0],
    ['1000000,00', 1_000_000],
    // Forma agrupada canônica pt-BR que o próprio app produz via
    // formatDecimalMoneyInput (toLocaleString 'pt-BR'): separador de milhar
    // '.' + decimais em vírgula é inequívoca e precisa ser parseável, senão
    // selecionar produto >= R$ 1.000 no catálogo gera total NaN na edição.
    ['1.500,00', 1500],
    ['1.234,56', 1234.56],
    ['1.234.567,89', 1234567.89],
    ['12.345,67', 12345.67],
    ['1.234,5', 1234.5],
  ])('parses valid amount %s', (value, expected) => {
    expect(parseDecimalMoneyInput(value)).toBe(expected);
  });

  it.each([
    '',
    '12,50,99',
    '20abc',
    '.50',
    '2,',
    '-1',
    // '1.234' sozinho continua ambíguo (1234 vs 1,234): rejeitado.
    '1.234',
    // Agrupamento malformado ou formato US não é a forma canônica pt-BR.
    '12.34,56',
    '1.2345,67',
    '1.23.456,78',
    '1,234.56',
    '1.234.567',
  ])('rejects malformed amount %s', (value) => {
    expect(parseDecimalMoneyInput(value)).toBeNull();
  });
});
