import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateToolArguments } = require('../../functions/mcp/validation.js');
const { TOOLS_METADATA } = require('../../functions/mcp/openapi.js');

describe('validação MCP da Onda 3', () => {
  it('rejeita listas abaixo do mínimo e aceita o limite', () => {
    const tool = { name: '__test_min_items', requestBody: { properties: { values: { type: 'array', minItems: 2, items: { type: 'string' } } } } };
    TOOLS_METADATA.push(tool);
    try {
      expect(() => validateToolArguments(tool.name, { values: ['um'] })).toThrow(/pelo menos 2/);
      expect(() => validateToolArguments(tool.name, { values: ['um', 'dois'] })).not.toThrow();
    } finally { TOOLS_METADATA.splice(TOOLS_METADATA.indexOf(tool), 1); }
  });

  it('falha fechada quando o schema usa padrão não cadastrado', () => {
    const tool = { name: '__test_unknown_pattern', requestBody: { properties: { value: { type: 'string', pattern: '^desconhecido$' } } } };
    TOOLS_METADATA.push(tool);
    try {
      expect(() => validateToolArguments(tool.name, { value: 'desconhecido' })).toThrow(/padrão de schema não reconhecido/);
    } finally { TOOLS_METADATA.splice(TOOLS_METADATA.indexOf(tool), 1); }
  });

  it('preserva valor monetário explicitamente nulo quando permitido', () => {
    expect(validateToolArguments('update_quote', { quoteNumber: 'ORC-0001', discount: null, idempotencyKey: 'teste-onda3-001' })).toMatchObject({ discount: null });
  });
});
