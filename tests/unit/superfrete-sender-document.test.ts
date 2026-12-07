import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeCpfCnpj } from '../../src/app/utils/documentFormat';

describe('SuperFrete sender document normalization', () => {
  it('preserves alphanumeric CNPJ characters and uppercase normalization', () => {
    expect(normalizeCpfCnpj('00.000.000/E08G-12')).toBe('00000000E08G12');
    expect(normalizeCpfCnpj('00.000.000/e08g-12')).toBe('00000000E08G12');
    expect(normalizeCpfCnpj('12.345.678/0001-95')).toBe('12345678000195');
    expect(normalizeCpfCnpj('') || undefined).toBeUndefined();
  });

  it('uses normalizeCpfCnpj instead of stripping non-digits for superfreteSenderDocument in SuperfreteGenerateLabelDialog', () => {
    const dialogPath = path.resolve(
      process.cwd(),
      'src/app/components/shipping/SuperfreteGenerateLabelDialog.tsx',
    );
    const source = fs.readFileSync(dialogPath, 'utf-8');

    expect(source).toContain("normalizeCpfCnpj(settings?.superfreteSenderDocument || '') || undefined");
    expect(source).not.toContain('superfreteSenderDocument?.replace(/\\D/g');
  });
});
