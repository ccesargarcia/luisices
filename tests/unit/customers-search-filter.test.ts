import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/firebase', () => ({
  auth: {},
  db: {},
  rtdb: {},
  storage: {},
  functions: {},
  authPersistenceReady: Promise.resolve(),
}));

import { matchesCustomerSearch } from '../../src/app/pages/Customers';

describe('matchesCustomerSearch', () => {
  const sampleCustomer = {
    name: 'João da Silva',
    phone: '(11) 96628-1233',
    email: 'joao.silva@exemplo.com',
    notes: 'Prefere entrega após às 14h',
  };

  it('retorna true para busca vazia ou apenas espaços', () => {
    expect(matchesCustomerSearch(sampleCustomer, '')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, '   ')).toBe(true);
  });

  it('busca por nome ignorando maiúsculas/minúsculas e acentos', () => {
    expect(matchesCustomerSearch(sampleCustomer, 'joao')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'JOÃO DA')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'Silva')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'Maria')).toBe(false);
  });

  it('busca por e-mail', () => {
    expect(matchesCustomerSearch(sampleCustomer, 'joao.silva@')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'EXEMPLO.COM')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'outro@exemplo.com')).toBe(false);
  });

  it('busca por observações (notes) ignorando acentos', () => {
    expect(matchesCustomerSearch(sampleCustomer, 'apos as 14h')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'entrega')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, 'urgente')).toBe(false);
  });

  it('busca por telefone numérico e formatado', () => {
    expect(matchesCustomerSearch(sampleCustomer, '123')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, '11966281233')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, '(11) 96628-1233')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, '96628-1233')).toBe(true);
    expect(matchesCustomerSearch(sampleCustomer, '999999999')).toBe(false);
  });

  it('não dá falso positivo em telefone quando a busca textual contém letras e números (regressão)', () => {
    const customerWithNumericPhone = {
      name: 'Ana Costa',
      phone: '11966281233',
      email: 'ana@exemplo.com',
      notes: 'Cliente recorrente',
    };

    expect(matchesCustomerSearch(customerWithNumericPhone, 'Cliente Inexistente XYZ123')).toBe(false);
    expect(matchesCustomerSearch(sampleCustomer, 'Cliente Inexistente XYZ123')).toBe(false);
  });
});
