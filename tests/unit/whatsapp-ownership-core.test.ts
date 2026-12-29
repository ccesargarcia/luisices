import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  checkWhatsAppChatOwnershipCore,
  MAX_OWNERSHIP_CHECK_PHONES,
} = require('../../functions/whatsapp/ownershipCore.js');

const normalizePhone = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.startsWith('55') ? digits : `55${digits}`;
};

function createDb(docs: Record<string, { userId?: unknown; customerName?: string; lastMessageTimestamp?: string }>) {
  const getAll = vi.fn(async (...refs: Array<{ id: string }>) =>
    refs.map((ref) => {
      const data = Object.prototype.hasOwnProperty.call(docs, ref.id) ? docs[ref.id] : undefined;
      return {
        exists: data !== undefined,
        data: () => data,
      };
    })
  );
  const docGet = vi.fn(async (id: string) => {
    const data = Object.prototype.hasOwnProperty.call(docs, id) ? docs[id] : undefined;
    return { exists: data !== undefined, data: () => data };
  });
  const set = vi.fn();
  const update = vi.fn();
  const db = {
    getAll,
    collection: () => ({
      doc: (id: string) => ({ id, get: () => docGet(id), set, update }),
    }),
  };
  return { db, getAll, docGet, set, update };
}

const sessionOf = (uid: string, role: string, whatsapp?: boolean) =>
  vi.fn().mockResolvedValue({
    uid,
    profile: { role, permissions: whatsapp === undefined ? {} : { whatsapp } },
  });

describe('checkWhatsAppChatOwnershipCore — posse somente-leitura sem vazamento', () => {
  it('matriz absent / own / other / ownerless (sem vazar nenhum campo do documento)', async () => {
    const { db, set, update } = createDb({
      '5511999990001': { userId: 'partner-a', customerName: 'Segredo A', lastMessageTimestamp: '2026-12-01T00:00:00.000Z' },
      '5511999990002': { userId: 'partner-b', customerName: 'Segredo B', lastMessageTimestamp: '2026-12-02T00:00:00.000Z' },
      '5511999990003': { customerName: 'Sem dono' },
      '5511999990004': { userId: '' },
      '5511999990005': { userId: 12345 },
    });

    const result = await checkWhatsAppChatOwnershipCore({
      request: {
        data: {
          phones: [
            '5511999990000', // absent
            '5511999990001', // own
            '5511999990002', // other
            '5511999990003', // ownerless -> other (fail-closed)
            '5511999990004', // empty string -> other (fail-closed)
            '5511999990005', // non-string -> other (fail-closed)
          ],
        },
      },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });

    expect(result).toEqual({
      ownership: {
        '5511999990000': 'absent',
        '5511999990001': 'own',
        '5511999990002': 'other',
        '5511999990003': 'other',
        '5511999990004': 'other',
        '5511999990005': 'other',
      },
    });
    expect(Object.keys(result)).toEqual(['ownership']);
    expect(set).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('portão: nega sem permissão de WhatsApp sem ler o Firestore (sem vazamento)', async () => {
    const { db, getAll } = createDb({ '5511999990001': { userId: 'partner-b' } });

    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: ['5511999990001'] } },
        db,
        assertActiveSession: sessionOf('partner-a', 'user', false),
        normalizePhone,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: ['5511999990001'] } },
        db,
        assertActiveSession: sessionOf('func-1', 'funcionario', false),
        normalizePhone,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(getAll).not.toHaveBeenCalled();
  });

  it('portão: admin, user e funcionario com permissão passam', async () => {
    const { db } = createDb({ '5511999990001': { userId: 'partner-a' } });

    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: ['5511999990001'] } },
        db,
        assertActiveSession: sessionOf('admin-1', 'admin'),
        normalizePhone,
      })
    ).resolves.toEqual({ ownership: { '5511999990001': 'other' } });

    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: ['5511999990001'] } },
        db,
        assertActiveSession: sessionOf('partner-a', 'user', true),
        normalizePhone,
      })
    ).resolves.toEqual({ ownership: { '5511999990001': 'own' } });

    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: ['5511999990001'] } },
        db,
        assertActiveSession: sessionOf('func-1', 'funcionario', true),
        normalizePhone,
      })
    ).resolves.toEqual({ ownership: { '5511999990001': 'other' } });
  });

  it('lote: normaliza, deduplica e ignora inválidos sem derrubar o lote', async () => {
    const { db, getAll } = createDb({ '5511988887777': { userId: 'partner-b' } });

    const result = await checkWhatsAppChatOwnershipCore({
      request: {
        data: {
          phones: [
            '(11) 98888-7777',
            '5511988887777',
            '11988887777',
            '',
            'abc',
            '123',
            null,
            42,
          ],
        },
      },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });

    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]).toHaveLength(1);
    expect(result).toEqual({ ownership: { '5511988887777': 'other' } });
  });

  it('lote: entrada vazia ou só inválidos retorna vazio sem ler Firestore', async () => {
    const { db, getAll } = createDb({});
    const result = await checkWhatsAppChatOwnershipCore({
      request: { data: { phones: ['', 'abc', null] } },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });
    expect(result).toEqual({ ownership: {} });
    expect(getAll).not.toHaveBeenCalled();
  });

  it('lote: rejeita phones não-array e mais de 100 telefones distintos', async () => {
    const { db, getAll } = createDb({});
    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: '5511988887777' } },
        db,
        assertActiveSession: sessionOf('partner-a', 'user', true),
        normalizePhone,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    const overLimit = Array.from(
      { length: MAX_OWNERSHIP_CHECK_PHONES + 1 },
      (_, i) => `551190000${String(i).padStart(4, '0')}`
    );
    await expect(
      checkWhatsAppChatOwnershipCore({
        request: { data: { phones: overLimit } },
        db,
        assertActiveSession: sessionOf('partner-a', 'user', true),
        normalizePhone,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(getAll).not.toHaveBeenCalled();
  });

  it('fio composto do próprio chamador: resolve own / absent / other (fail-closed se dono divergir)', async () => {
    const OWN_EXISTING = '5511975526876__partner-a';
    const OWN_ABSENT = '5511975529999__partner-a';
    const OWN_MISMATCH = '5511975528888__partner-a';
    const { db, set, update } = createDb({
      [OWN_EXISTING]: { userId: 'partner-a', customerName: 'Cliente Avulso' },
      [OWN_MISMATCH]: { userId: 'partner-b', customerName: 'Outro Dono' },
    });

    const result = await checkWhatsAppChatOwnershipCore({
      request: {
        data: {
          phones: [OWN_EXISTING, OWN_ABSENT, OWN_MISMATCH],
        },
      },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });

    expect(result).toEqual({
      ownership: {
        [OWN_EXISTING]: 'own',
        [OWN_ABSENT]: 'absent',
        [OWN_MISMATCH]: 'other',
      },
    });
    expect(set).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('fio composto de terceiro: nunca lê o Firestore nem expõe existência ou campos', async () => {
    const THIRD_EXISTS = '5511975526876__partner-b';
    const THIRD_ABSENT = '5511975521111__partner-b';
    const { db, getAll, docGet } = createDb({
      [THIRD_EXISTS]: { userId: 'partner-b', customerName: 'Segredo de B' },
    });

    const result = await checkWhatsAppChatOwnershipCore({
      request: {
        data: {
          phones: [THIRD_EXISTS, THIRD_ABSENT],
        },
      },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });

    expect(result).toEqual({
      ownership: {
        [THIRD_EXISTS]: 'other',
        [THIRD_ABSENT]: 'other',
      },
    });
    expect(getAll).not.toHaveBeenCalled();
    expect(docGet).not.toHaveBeenCalled();
  });

  it('lote misto: telefone puro + composto próprio + composto de terceiro preserva contrato', async () => {
    const PURE_OWN = '5511999990001';
    const PURE_OTHER = '5511999990002';
    const COMP_OWN = '5511999990002__partner-a';
    const COMP_THIRD = '5511999990001__partner-b';
    const { db, getAll } = createDb({
      [PURE_OWN]: { userId: 'partner-a' },
      [PURE_OTHER]: { userId: 'partner-b' },
      [COMP_OWN]: { userId: 'partner-a' },
      [COMP_THIRD]: { userId: 'partner-b' },
    });

    const result = await checkWhatsAppChatOwnershipCore({
      request: {
        data: {
          phones: [PURE_OWN, PURE_OTHER, COMP_OWN, COMP_THIRD, `${PURE_OTHER}__`],
        },
      },
      db,
      assertActiveSession: sessionOf('partner-a', 'user', true),
      normalizePhone,
    });

    expect(result).toEqual({
      ownership: {
        [PURE_OWN]: 'own',
        [PURE_OTHER]: 'other',
        [COMP_OWN]: 'own',
        [COMP_THIRD]: 'other',
      },
    });
    // Apenas PURE_OWN, PURE_OTHER e COMP_OWN são lidos — COMP_THIRD não é consultado.
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0].map((ref: any) => ref.id)).toEqual([
      PURE_OWN,
      PURE_OTHER,
      COMP_OWN,
    ]);
  });
});
