import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/lib/firebase', () => ({
  db: {},
  auth: {},
  storage: {},
}));
vi.mock('../../../src/services/firebaseCustomerService', () => ({
  firebaseCustomerService: {
    getCustomers: vi.fn(),
    createCustomer: vi.fn(),
  },
}));
vi.mock('../../../src/services/firebaseOrderService', () => ({
  firebaseOrderService: {
    createOrder: vi.fn(),
  },
}));

import {
  executeOrdersImport,
  parseOrdersExcelFile,
  parsePaymentStatusValue,
  ParsedOrderRow,
} from '../../../src/app/utils/importOrdersExcel';
import { updateReviewedImportRow } from '../../../src/app/utils/importOrdersReview';
import { firebaseCustomerService } from '../../../src/services/firebaseCustomerService';
import { firebaseOrderService } from '../../../src/services/firebaseOrderService';

function makeRow(overrides: Partial<ParsedOrderRow> = {}): ParsedOrderRow {
  return {
    rowIndex: 2,
    customerName: 'Ana',
    customerPhone: '',
    productName: 'Agenda Floral',
    quantity: 1,
    price: 100,
    deliveryDate: '2026-11-20',
    status: 'pending',
    paymentStatus: 'pending',
    paidAmount: 0,
    remainingAmount: 100,
    paymentMethod: null,
    isValid: true,
    errors: [],
    warnings: [],
    rawData: {},
    ...overrides,
  };
}

describe('Auditoria importador — Achados 01, 02 e 04', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Achado 01 — Homônimos, e-mail como evidência e conflitos', () => {
    it.each([
      ['ordem [ana1, ana2]', ['ana-1', 'ana-2']],
      ['ordem [ana2, ana1]', ['ana-2', 'ana-1']],
    ])('vincula pelo e-mail da linha independentemente da ordem da consulta (%s)', async (_label, order) => {
      const ana1 = { id: 'ana-1', name: 'Ana', phone: '', email: 'ana1@example.com', userId: 'owner' } as any;
      const ana2 = { id: 'ana-2', name: 'Ana', phone: '', email: 'ana2@example.com', userId: 'owner' } as any;
      const list = order[0] === 'ana-1' ? [ana1, ana2] : [ana2, ana1];

      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue(list);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder').mockResolvedValue({ id: 'ord-1' } as any);

      const res = await executeOrdersImport(
        [makeRow({ customerEmail: 'ANA1@example.com' })],
        'owner',
      );

      expect(res.successCount).toBe(1);
      expect(res.errorCount).toBe(0);
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'ana-1' }));
    });

    it('envia para revisão sem vincular nem criar quando há homônimos sem telefone e sem e-mail', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-1', name: 'Ana', phone: '', email: 'ana1@example.com', userId: 'owner' } as any,
        { id: 'ana-2', name: 'Ana', phone: '', email: 'ana2@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      const res = await executeOrdersImport([makeRow({ customerPhone: '', customerEmail: undefined })], 'owner');

      expect(res.successCount).toBe(0);
      expect(res.errorCount).toBe(1);
      expect(res.errors[0]).toMatchObject({ stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('envia para revisão quando telefone e e-mail apontam para clientes diferentes', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-1', name: 'Ana', phone: '(11) 91111-1111', email: 'ana1@example.com', userId: 'owner' } as any,
        { id: 'ana-2', name: 'Ana', phone: '11922222222', email: 'ana2@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      const res = await executeOrdersImport(
        [makeRow({ customerPhone: '11 91111-1111', customerEmail: 'ana2@example.com' })],
        'owner',
      );

      expect(res.successCount).toBe(0);
      expect(res.errorCount).toBe(1);
      expect(res.errors[0]).toMatchObject({ stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('Achado 01-A: envia para revisão quando linha tem telefone diferente do cadastrado no match por e-mail único', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-email', name: 'Ana', phone: '11911111111', email: 'ana@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      const res = await executeOrdersImport(
        [makeRow({ customerPhone: '11999999999', customerEmail: 'ana@example.com' })],
        'owner',
      );

      expect(res.successCount).toBe(0);
      expect(res.errorCount).toBe(1);
      expect(res.errors[0]).toMatchObject({ stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('Achado 01-A: aceita match por e-mail único quando a linha traz telefone e o cliente não tem telefone cadastrado', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-email-sem-fone', name: 'Ana', phone: '', email: 'ana@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder').mockResolvedValue({ id: 'ord-email-fone' } as any);

      const res = await executeOrdersImport(
        [makeRow({ customerPhone: '11999999999', customerEmail: 'ana@example.com' })],
        'owner',
      );

      expect(res.successCount).toBe(1);
      expect(res.errorCount).toBe(0);
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'ana-email-sem-fone' }));
    });

    it('Achado R4-1: retém telefone novo de match por e-mail único para linha seguinte sem e-mail não duplicar cliente', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-email-sem-fone', name: 'Ana', phone: '', email: 'ana@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder')
        .mockResolvedValueOnce({ id: 'ord-r4-1a' } as any)
        .mockResolvedValueOnce({ id: 'ord-r4-1b' } as any);

      const res = await executeOrdersImport([
        makeRow({ rowIndex: 2, customerPhone: '11999999999', customerEmail: 'ana@example.com' }),
        makeRow({ rowIndex: 3, customerPhone: '(11) 99999-9999', customerEmail: undefined }),
      ], 'owner');

      expect(res.successCount).toBe(2);
      expect(res.errorCount).toBe(0);
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ customerId: 'ana-email-sem-fone' }));
      expect(createOrderSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ customerId: 'ana-email-sem-fone' }));
    });

    it('Achado R4-1: mantém disciplina de conflito se linha seguinte usa telefone retido com e-mail de outro cliente', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-1', name: 'Ana', phone: '', email: 'ana1@example.com', userId: 'owner' } as any,
        { id: 'ana-2', name: 'Ana', phone: '', email: 'ana2@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder').mockResolvedValue({ id: 'ord-r4-1c' } as any);

      const res = await executeOrdersImport([
        makeRow({ rowIndex: 2, customerPhone: '11988887777', customerEmail: 'ana1@example.com' }),
        makeRow({ rowIndex: 3, customerPhone: '11988887777', customerEmail: 'ana2@example.com' }),
      ], 'owner');

      expect(res.successCount).toBe(1);
      expect(res.errorCount).toBe(1);
      expect(res.errors[0]).toMatchObject({ rowIndex: 3, stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).toHaveBeenCalledTimes(1);
    });

    it('Achado R5-1: rejeita com ambiguous-customer quando retenção encontra identificador reivindicado por outro cliente', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'cust-x', name: 'Ana', phone: '11911111111', email: '', userId: 'owner' } as any,
        { id: 'cust-z', name: 'Bia', phone: '', email: 'bia@example.com', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      // Match por telefone com cust-x, mas e-mail da linha é reivindicado por cust-z
      const resEmailConflict = await executeOrdersImport([
        makeRow({ rowIndex: 2, customerPhone: '11911111111', customerEmail: 'bia@example.com' }),
      ], 'owner');

      expect(resEmailConflict.successCount).toBe(0);
      expect(resEmailConflict.errorCount).toBe(1);
      expect(resEmailConflict.errors[0]).toMatchObject({ rowIndex: 2, stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();

      // Sentido inverso: match por e-mail com cust-z, mas telefone da linha é reivindicado por cust-x
      const resPhoneConflict = await executeOrdersImport([
        makeRow({ rowIndex: 3, customerName: 'Bia', customerPhone: '11911111111', customerEmail: 'bia@example.com' }),
      ], 'owner');

      expect(resPhoneConflict.successCount).toBe(0);
      expect(resPhoneConflict.errorCount).toBe(1);
      expect(resPhoneConflict.errors[0]).toMatchObject({ rowIndex: 3, stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('Achado R6B: trata e-mail retido na divergência das linhas seguintes (não vincula segundo e-mail em silêncio)', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'cust-tel', name: 'Ana', phone: '11911111111', email: '', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer').mockResolvedValue('cust-new-email2');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder')
        .mockResolvedValueOnce({ id: 'ord-r6b-1' } as any)
        .mockResolvedValueOnce({ id: 'ord-r6b-2' } as any);

      const res = await executeOrdersImport([
        makeRow({ rowIndex: 2, customerName: 'Ana', customerPhone: '11911111111', customerEmail: 'email1@example.com' }),
        makeRow({ rowIndex: 3, customerName: 'Ana', customerPhone: '11911111111', customerEmail: 'email2@example.com' }),
        makeRow({ rowIndex: 4, customerName: 'Outra Pessoa', customerPhone: '', customerEmail: 'email2@example.com' }),
      ], 'owner');

      // Linha 2 vincula a cust-tel; linha 3 diverge do e-mail retido (ambiguous-customer);
      // linha 4 só com email2 e nome diferente NÃO vincula em silêncio a cust-tel.
      expect(res.successCount).toBe(2);
      expect(res.errorCount).toBe(1);
      expect(res.errors[0]).toMatchObject({ rowIndex: 3, stage: 'customer', code: 'ambiguous-customer' });
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
      expect(createOrderSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ customerId: 'cust-tel' }));
      expect(createOrderSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ customerId: 'cust-new-email2' }));
    });

    it('normaliza formatos diferentes de telefone para vincular ao cliente correto', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'ana-phone', name: 'Ana', phone: '+55 (11) 98888-7777', userId: 'owner' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder').mockResolvedValue({ id: 'ord-phone' } as any);

      const res = await executeOrdersImport(
        [makeRow({ customerPhone: '5511988887777' })],
        'owner',
      );

      expect(res.successCount).toBe(1);
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'ana-phone' }));
    });

    it('ignora clientes pertencentes a outro userId', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValue([
        { id: 'other-ana', name: 'Ana', phone: '', email: 'ana@example.com', userId: 'other-user' } as any,
      ]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer').mockResolvedValue('owner-ana');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder').mockResolvedValue({ id: 'ord-owner' } as any);

      const res = await executeOrdersImport(
        [makeRow({ customerEmail: 'ana@example.com' })],
        'owner',
      );

      expect(res.successCount).toBe(1);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
      expect(createOrderSpy).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'owner-ana' }));
    });
  });

  describe('Achado 02 — Falha na consulta de clientes existentes', () => {
    it.each([
      ['unavailable', 'indisponível'],
      ['permission-denied', 'permiss'],
    ])('interrompe importação sem criar cliente ou pedido quando getCustomers falha (%s)', async (code, expectedMsg) => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockRejectedValue(
        Object.assign(new Error(`Mock ${code}`), { code }),
      );
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer');
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      await expect(executeOrdersImport([makeRow()], 'owner')).rejects.toThrow(new RegExp(expectedMsg, 'i'));
      expect(createCustomerSpy).not.toHaveBeenCalled();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('interrompe importação mesmo com autoCreateCustomer: false quando getCustomers falha', async () => {
      vi.spyOn(firebaseCustomerService, 'getCustomers').mockRejectedValue(
        Object.assign(new Error('Network down'), { code: 'unavailable' }),
      );
      const createOrderSpy = vi.spyOn(firebaseOrderService, 'createOrder');

      await expect(
        executeOrdersImport([makeRow()], 'owner', { autoCreateCustomer: false }),
      ).rejects.toThrow();
      expect(createOrderSpy).not.toHaveBeenCalled();
    });

    it('diferencia consulta vazia (cria normalmente) de falha e vincula na retomada', async () => {
      const getSpy = vi.spyOn(firebaseCustomerService, 'getCustomers').mockResolvedValueOnce([]);
      const createCustomerSpy = vi.spyOn(firebaseCustomerService, 'createCustomer').mockResolvedValue('new-ana');
      const createOrderSpy = vi
        .spyOn(firebaseOrderService, 'createOrder')
        .mockRejectedValueOnce(Object.assign(new Error('Temp fail'), { code: 'unavailable' }))
        .mockResolvedValueOnce({ id: 'ord-retry' } as any);

      const firstAttempt = await executeOrdersImport([makeRow()], 'owner');
      expect(firstAttempt.errorCount).toBe(1);
      expect(firstAttempt.errors[0]).toMatchObject({ stage: 'order', code: 'unavailable' });
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);

      getSpy.mockResolvedValueOnce([{ id: 'new-ana', name: 'Ana', phone: '', userId: 'owner' } as any]);
      const retryAttempt = await executeOrdersImport([makeRow()], 'owner');
      expect(retryAttempt.successCount).toBe(1);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
      expect(createOrderSpy).toHaveBeenLastCalledWith(expect.objectContaining({ customerId: 'new-ana' }));
    });
  });

  describe('Achado 04 — Interpretação de status de pagamento', () => {
    it.each([
      ['Pago', 100, 100, 'paid'],
      ['pago, não parcial', 100, 100, 'paid'],
      ['pago, não parcialmente', 100, 100, 'paid'],
      ['quitado, não parcial', 100, 100, 'paid'],
      ['não parcial', 0, 100, 'pending'],
      ['não parcial', 100, 100, 'paid'],
      ['  quitado ', 100, 100, 'paid'],
      ['Liquidado', 100, 100, 'paid'],
      ['Não pago', 0, 100, 'pending'],
      ['Nao pago', 0, 100, 'pending'],
      ['NÃO   PAGO', 0, 100, 'pending'],
      ['Não quitado', 0, 100, 'pending'],
      ['Nao quitado', 0, 100, 'pending'],
      ['Não foi quitado', 0, 100, 'pending'],
      ['Não liquidado', 0, 100, 'pending'],
      ['Nao liquidado', 0, 100, 'pending'],
      ['Nunca pago', 0, 100, 'pending'],
      ['Jamais quitado', 0, 100, 'pending'],
      ['Sem entrada', 0, 100, 'pending'],
      ['Sem sinal', 0, 100, 'pending'],
      ['Sem adiantamento', 0, 100, 'pending'],
      ['Sem pagamento', 0, 100, 'pending'],
      ['Em aberto', 0, 100, 'pending'],
      ['Pendente', 0, 100, 'pending'],
      ['Parcialmente pago', 30, 100, 'partial'],
      ['Pago parcialmente', 30, 100, 'partial'],
      ['Pago parcelado', 100, 100, 'paid'],
      ['parcela paga', 50, 100, 'partial'],
      ['parcela paga', 100, 100, 'paid'],
      ['pagou 1 parcela', 30, 90, 'partial'],
      ['pagou uma parcela', 30, 90, 'partial'],
      ['2 parcelas pagas', 60, 100, 'partial'],
      ['2 parcelas pagas', 100, 100, 'paid'],
      ['parcial', 100, 100, 'partial'],
      ['parcela pendente', 0, 100, 'pending'],
      ['parcela em aberto', 0, 100, 'pending'],
      ['ENTRADA', 30, 100, 'partial'],
      ['Sinal', 30, 100, 'partial'],
      ['', 100, 100, 'paid'],
      ['', 30, 100, 'partial'],
      ['', 0, 100, 'pending'],
      ['', -10, 100, 'pending'],
      ['', -10, -10, 'pending'],
    ])('mapeia %j (pago=%d / total=%d) para %s', (raw, paid, total, expected) => {
      expect(parsePaymentStatusValue(raw, paid, total)).toBe(expected);
    });

    it.each([
      ['não parcialmente pago', 30, 100],
      ['nao parcialmente pago', 0, 100],
      ['não parcial, pago', 100, 100],
      ['sem parcial, pago', 100, 100],
      ['não parcial pago', 100, 100],
      ['sem parcial pago', 100, 100],
      ['parcialmente não pago', 30, 100],
      ['parcial nao pago', 30, 100],
      ['parcial sem pagamento', 30, 100],
      ['parcial nunca pago', 30, 100],
      ['não pago, parcial', 30, 100],
      ['não parcial', 50, 100],
      ['não pago, quitado', 100, 100],
      ['nao pago, pago', 100, 100],
      ['não quitado, pago', 100, 100],
      ['sem entrada, pago', 100, 100],
      ['nunca pago, quitado', 100, 100],
      ['pendente, quitado', 100, 100],
      ['parcial, quitado', 100, 100],
      ['nao sei', 0, 100],
      ['Talvez', 100, 100],
      ['Estornado', 30, 100],
    ])('Achado 04-A/04-B: não infere status para texto divergente ou desconhecido (%j)', (raw, paid, total) => {
      expect(parsePaymentStatusValue(raw, paid, total)).toBeNull();
    });

    it('Achado 04-A/04-B: invalida prévia sem preencher status inferido para textos negados/contraditórios/desconhecidos', async () => {
      const XLSX = await import('xlsx');
      const rows = [
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 30, 'Status do Pagamento': 'não parcialmente pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 30, 'Status do Pagamento': 'parcialmente não pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 30, 'Status do Pagamento': 'parcial nao pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 100, 'Status do Pagamento': 'não pago, quitado' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 100, 'Status do Pagamento': 'Talvez' },
      ];
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
      const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      const parsed = await parseOrdersExcelFile(new File([data], 'rodada2.xlsx'));

      expect(parsed.validRows).toHaveLength(0);
      expect(parsed.invalidRows).toHaveLength(5);
      for (const row of parsed.invalidRows) {
        expect(row.isValid).toBe(false);
        expect(row.paymentStatus).toBe('');
        expect(row.errors.join(' ')).toMatch(/não reconhecido|divergente/i);
      }
    });

    it('Achado R4-2: importa "Pago parcelado" quitado como paid na prévia XLSX', async () => {
      const XLSX = await import('xlsx');
      const ws = XLSX.utils.json_to_sheet([
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 100, 'Status do Pagamento': 'Pago parcelado' },
      ]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
      const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      const parsed = await parseOrdersExcelFile(new File([data], 'pago-parcelado.xlsx'));

      expect(parsed.validRows).toHaveLength(1);
      expect(parsed.invalidRows).toHaveLength(0);
      expect(parsed.validRows[0].paymentStatus).toBe('paid');
    });

    it('Achado R6: prévia e revalidação classificam Não quitado, Não liquidado, Nunca pago e Sem entrada como pendente (e rejeitam contradição com valores)', async () => {
      const XLSX = await import('xlsx');
      const rows = [
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Não quitado' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Não liquidado' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Nunca pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Sem entrada' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 50, 'Status do Pagamento': 'Não quitado' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Quitado' },
      ];
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
      const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      const parsed = await parseOrdersExcelFile(new File([data], 'rodada6.xlsx'));

      expect(parsed.validRows).toHaveLength(4);
      expect(parsed.invalidRows).toHaveLength(2);
      for (const row of parsed.validRows) {
        expect(row.paymentStatus).toBe('pending');
        expect(row.paidAmount).toBe(0);
        // Revalidação via updateReviewedImportRow deve manter o mesmo veredito
        const revalidated = updateReviewedImportRow(row, {});
        expect(revalidated.isValid).toBe(true);
        expect(revalidated.paymentStatus).toBe('pending');
        // Edição contraditória (paidAmount > 0 com pending) deve invalidar
        const contradicted = updateReviewedImportRow(row, { paidAmount: 50 });
        expect(contradicted.isValid).toBe(false);
      }
      // Linhas contraditórias (negação com pago=50, quitação com pago=0) devem ficar inválidas
      for (const row of parsed.invalidRows) {
        expect(row.isValid).toBe(false);
      }
      // Correção manual na prévia deve tornar a linha válida novamente
      const fixed = updateReviewedImportRow(parsed.invalidRows[0], { paidAmount: 0 });
      expect(fixed.isValid).toBe(true);
      expect(fixed.paymentStatus).toBe('pending');
    });

    it('rejeita textos desconhecidos, negativos e divergências em XLSX, XLS e CSV', async () => {
      const XLSX = await import('xlsx');
      const rows = [
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 0, 'Status do Pagamento': 'Talvez' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 100, 'Status do Pagamento': 'Não pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': 100, 'Status do Pagamento': 'Parcialmente pago' },
        { Cliente: 'Ana', Produto: 'Agenda', 'Valor Total': 100, 'Valor Pago': -10, 'Status do Pagamento': 'Parcial' },
      ];
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');

      for (const bookType of ['xlsx', 'biff8', 'csv'] as const) {
        const ext = bookType === 'biff8' ? 'xls' : bookType;
        const data = XLSX.write(wb, { type: bookType === 'csv' ? 'string' : 'array', bookType });
        const file = new File([data], `teste.${ext}`);
        const parsed = await parseOrdersExcelFile(file);

        expect(parsed.validRows).toHaveLength(0);
        expect(parsed.invalidRows).toHaveLength(4);
      }
    });
  });
});
