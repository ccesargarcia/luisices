import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory Firestore store for transactional tests
const inMemoryStore = new Map<string, any>();

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'user-123', email: 'atelier@example.com' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => {
  return {
    collection: vi.fn((_db, collName) => ({
      collName,
      path: collName,
    })),
    doc: vi.fn((first: any, ...parts: string[]) => {
      if (typeof first === 'object' && first !== null && 'path' in first) {
        const coll = first.path;
        const id = parts[0] || `auto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const fullPath = `${coll}/${id}`;
        return { path: fullPath, id, collName: coll };
      }
      let fullPath = '';
      if (typeof parts[0] === 'object' && parts[0] !== null && 'path' in parts[0]) {
        const coll = (parts[0] as any).path;
        const id = parts[1] || `auto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        fullPath = `${coll}/${id}`;
        return { path: fullPath, id, collName: coll };
      }
      fullPath = parts.join('/');
      const segs = fullPath.split('/');
      const id = segs[segs.length - 1];
      const collName = segs.slice(0, segs.length - 1).join('/');
      return { path: fullPath, id, collName };
    }),
    getDocs: vi.fn(async (q: any) => {
      const coll = q.collName || q.path || '';
      const clauses: Array<{ field: string; op: string; value: any }> = q.clauses || [];
      const docs: any[] = [];
      for (const [key, val] of inMemoryStore.entries()) {
        if (key.startsWith(`${coll}/`)) {
          const matches = clauses.every((c) => {
            if (c.op === '==') return val[c.field] === c.value;
            return true;
          });
          if (matches) {
            docs.push({
              id: key.replace(`${coll}/`, ''),
              data: () => ({ ...val }),
              ref: { path: key, id: key.replace(`${coll}/`, ''), collName: coll },
            });
          }
        }
      }
      return { docs };
    }),
    getDoc: vi.fn(async (ref: any) => {
      const val = inMemoryStore.get(ref.path);
      return {
        exists: () => !!val,
        id: ref.id,
        data: () => (val ? { ...val } : undefined),
      };
    }),
    setDoc: vi.fn(async (ref: any, data: any) => {
      inMemoryStore.set(ref.path, { ...data });
    }),
    updateDoc: vi.fn(async (ref: any, data: any) => {
      const existing = inMemoryStore.get(ref.path) || {};
      inMemoryStore.set(ref.path, { ...existing, ...data });
    }),
    deleteDoc: vi.fn(async (ref: any) => {
      inMemoryStore.delete(ref.path);
    }),
    addDoc: vi.fn(async (collRef: any, data: any) => {
      const coll = collRef.collName || collRef.path || 'collection';
      const id = `auto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const fullPath = `${coll}/${id}`;
      inMemoryStore.set(fullPath, { ...data });
      return { id, path: fullPath };
    }),
    query: vi.fn((coll, ...clauses) => ({
      collName: coll.collName || coll.path,
      path: coll.path || coll.collName,
      clauses: clauses.filter(Boolean),
    })),
    where: vi.fn((field: string, op: string, value: any) => ({ field, op, value })),
    orderBy: vi.fn(),
    onSnapshot: vi.fn(),
    writeBatch: vi.fn(),
    runTransaction: vi.fn(async (_db, updateFunction) => {
      const pendingWrites: Array<() => void> = [];
      let hasWritten = false;
      const tx = {
        get: vi.fn(async (ref: any) => {
          if (hasWritten) {
            throw new Error('Firestore transactions require all reads to be executed before all writes.');
          }
          const val = inMemoryStore.get(ref.path);
          return {
            exists: () => !!val,
            id: ref.id,
            data: () => (val ? { ...val } : undefined),
          };
        }),
        set: vi.fn((ref: any, data: any) => {
          hasWritten = true;
          pendingWrites.push(() => {
            inMemoryStore.set(ref.path, { ...data });
          });
        }),
        update: vi.fn((ref: any, data: any) => {
          hasWritten = true;
          pendingWrites.push(() => {
            const existing = inMemoryStore.get(ref.path) || {};
            inMemoryStore.set(ref.path, { ...existing, ...data });
          });
        }),
        delete: vi.fn((ref: any) => {
          hasWritten = true;
          pendingWrites.push(() => {
            inMemoryStore.delete(ref.path);
          });
        }),
      };

      const result = await updateFunction(tx);
      // Atomic commit of all pending writes in transaction
      for (const applyWrite of pendingWrites) {
        applyWrite();
      }
      return result;
    }),
  };
});

import { firebasePricingService } from '../../src/services/firebasePricingService';

describe('Etapa 6: Compras e Estoque Transacional (Achado 9)', () => {
  beforeEach(() => {
    inMemoryStore.clear();
  });

  it('valida entradas e rejeita valores numéricos negativos ou inválidos', async () => {
    await expect(
      firebasePricingService.addPurchaseRecord({
        supplyId: 'supp-1',
        supplyName: 'Papel Fotográfico',
        category: 'papeis',
        date: '2026-10-01',
        store: 'Kalunga',
        quantity: 0,
        unit: 'folha',
        price: 50,
        shippingCost: 0,
        totalPrice: 50,
        unitCost: 0,
      })
    ).rejects.toThrow('A quantidade da compra deve ser um número positivo.');

    await expect(
      firebasePricingService.addPurchaseRecord({
        supplyId: 'supp-1',
        supplyName: 'Papel Fotográfico',
        category: 'papeis',
        date: '2026-10-01',
        store: 'Kalunga',
        quantity: 10,
        unit: 'folha',
        price: -10,
        shippingCost: 0,
        totalPrice: -10,
        unitCost: 0,
      })
    ).rejects.toThrow('O valor pago da compra não pode ser negativo.');

    await expect(
      firebasePricingService.addPurchaseRecord({
        supplyId: 'supp-1',
        supplyName: 'Papel Fotográfico',
        category: 'papeis',
        date: '2026-10-01',
        store: 'Kalunga',
        quantity: 10,
        unit: 'folha',
        price: 50,
        shippingCost: -5,
        totalPrice: 45,
        unitCost: 4.5,
      })
    ).rejects.toThrow('O frete não pode ser negativo.');

    expect(inMemoryStore.size).toBe(0);
  });

  it('estoque 10 e duas compras de 5 resultam em 20 e dois movimentos registrados atomicamente', async () => {
    inMemoryStore.set('supplies/supp-paper', {
      name: 'Papel Opaline 180g',
      category: 'papeis',
      currentStock: 10,
      minStock: 5,
      needsReorder: false,
      unit: 'folha',
      userId: 'user-123',
    });

    const purchase1 = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'purch-1',
      supplyId: 'supp-paper',
      supplyName: 'Papel Opaline 180g',
      category: 'papeis',
      date: '2026-10-01',
      store: 'Papelaria Central',
      quantity: 5,
      unit: 'folha',
      price: 25,
      shippingCost: 5,
      totalPrice: 30,
      unitCost: 6,
    });

    const purchase2 = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'purch-2',
      supplyId: 'supp-paper',
      supplyName: 'Papel Opaline 180g',
      category: 'papeis',
      date: '2026-10-01',
      store: 'Distribuidora Papel',
      quantity: 5,
      unit: 'folha',
      price: 20,
      shippingCost: 0,
      totalPrice: 20,
      unitCost: 4,
    });

    expect(purchase1.id).toBe('user-123_purch-1');
    expect(purchase2.id).toBe('user-123_purch-2');

    const updatedSupply = inMemoryStore.get('supplies/supp-paper');
    expect(updatedSupply.currentStock).toBe(20);

    const p1Record = inMemoryStore.get('purchaseHistory/user-123_purch-1');
    const p2Record = inMemoryStore.get('purchaseHistory/user-123_purch-2');
    expect(p1Record).toBeDefined();
    expect(p1Record.status).toBe('active');
    expect(p2Record).toBeDefined();
    expect(p2Record.status).toBe('active');
  });

  it('retry da mesma compra com chave de idempotência retorna o movimento existente sem duplicar estoque', async () => {
    inMemoryStore.set('supplies/supp-ink', {
      name: 'Tinta Magenta',
      currentStock: 2,
      minStock: 1,
      userId: 'user-123',
    });

    const payload = {
      idempotencyKey: 'retry-key-abc',
      supplyId: 'supp-ink',
      supplyName: 'Tinta Magenta',
      category: 'impressao_tintas' as const,
      date: '2026-10-01',
      store: 'Epson Store',
      quantity: 3,
      unit: 'unidade' as const,
      price: 90,
      shippingCost: 10,
      totalPrice: 100,
      unitCost: 33.3333,
    };

    const firstCall = await firebasePricingService.addPurchaseRecord(payload);
    expect(firstCall.id).toBe('user-123_retry-key-abc');
    expect(inMemoryStore.get('supplies/supp-ink').currentStock).toBe(5);

    const secondCall = await firebasePricingService.addPurchaseRecord(payload);
    expect(secondCall.id).toBe('user-123_retry-key-abc');

    expect(inMemoryStore.get('supplies/supp-ink').currentStock).toBe(5);

    let purchaseCount = 0;
    for (const key of inMemoryStore.keys()) {
      if (key.startsWith('purchaseHistory/')) purchaseCount++;
    }
    expect(purchaseCount).toBe(1);
  });

  it('falha no saldo não deixa histórico de compra confirmado', async () => {
    const { runTransaction } = await import('firebase/firestore');
    vi.mocked(runTransaction).mockImplementationOnce(async (_db: any, fn: any) => {
      const tx = {
        get: vi.fn().mockRejectedValueOnce(new Error('Simulated network / Firestore failure')),
        set: vi.fn(),
        update: vi.fn(),
      };
      await fn(tx);
    });

    await expect(
      firebasePricingService.addPurchaseRecord({
        idempotencyKey: 'purch-failed',
        supplyId: 'supp-any',
        supplyName: 'Item Qualquer',
        category: 'outros',
        date: '2026-10-01',
        store: 'Loja',
        quantity: 10,
        unit: 'unidade',
        price: 100,
        shippingCost: 0,
        totalPrice: 100,
        unitCost: 10,
      })
    ).rejects.toThrow('Simulated network / Firestore failure');

    expect(inMemoryStore.has('purchaseHistory/purch-failed')).toBe(false);
  });

  it('cancelamento de compra estorna estoque e preserva registro como cancelado para auditoria', async () => {
    inMemoryStore.set('supplies/supp-ribbon', {
      name: 'Fita Cetim 22mm',
      currentStock: 15,
      minStock: 2,
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/purch-ribbon-1', {
      supplyId: 'supp-ribbon',
      supplyName: 'Fita Cetim 22mm',
      quantity: 5,
      price: 30,
      status: 'active',
      userId: 'user-123',
    });

    const result = await firebasePricingService.cancelPurchaseRecord('purch-ribbon-1', {
      reason: 'Compra cancelada por avaria na entrega',
    });

    expect(result.success).toBe(true);
    expect(result.revertedQuantity).toBe(5);
    expect(result.unreversedQuantity).toBe(0);

    expect(inMemoryStore.get('supplies/supp-ribbon').currentStock).toBe(10);

    const purchaseDoc = inMemoryStore.get('purchaseHistory/purch-ribbon-1');
    expect(purchaseDoc.status).toBe('cancelled');
    expect(purchaseDoc.cancellationReason).toBe('Compra cancelada por avaria na entrega');
    expect(purchaseDoc.cancelledAt).toBeDefined();
  });

  it('cancelamento repetido é idempotente e não estorna estoque uma segunda vez', async () => {
    inMemoryStore.set('supplies/supp-ribbon', {
      name: 'Fita Cetim 22mm',
      currentStock: 10,
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/purch-ribbon-cancelled', {
      supplyId: 'supp-ribbon',
      supplyName: 'Fita Cetim 22mm',
      quantity: 5,
      price: 30,
      status: 'cancelled',
      revertedQuantity: 5,
      unreversedQuantity: 0,
      cancelledAt: '2026-10-01T00:00:00.000Z',
      userId: 'user-123',
    });

    const result = await firebasePricingService.cancelPurchaseRecord('purch-ribbon-cancelled');
    expect(result.success).toBe(true);
    expect(result.revertedQuantity).toBe(5);

    expect(inMemoryStore.get('supplies/supp-ribbon').currentStock).toBe(10);
  });

  it('trata compra parcialmente consumida: estorna até o limite disponível sem deixar saldo negativo', async () => {
    inMemoryStore.set('supplies/supp-mug', {
      name: 'Caneca Branca',
      currentStock: 4,
      minStock: 2,
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/purch-mug-10', {
      supplyId: 'supp-mug',
      supplyName: 'Caneca Branca',
      quantity: 10,
      price: 150,
      status: 'active',
      userId: 'user-123',
    });

    const result = await firebasePricingService.cancelPurchaseRecord('purch-mug-10');
    expect(result.success).toBe(true);
    expect(result.revertedQuantity).toBe(4);
    expect(result.unreversedQuantity).toBe(6);

    const supply = inMemoryStore.get('supplies/supp-mug');
    expect(supply.currentStock).toBe(0);
    expect(supply.needsReorder).toBe(true);
  });

  it('permite cadastrar insumos com quantidades customizadas e calcula custo unitário preciso', async () => {
    const created = await firebasePricingService.createSupply({
      name: 'Papel Fotográfico Glossy 180g',
      category: 'papeis',
      packageQuantity: 250,
      unit: 'folha',
      purchasePrice: 62.5,
      shippingCost: 12.5,
      unitCost: (62.5 + 12.5) / 250,
      currentStock: 250,
      minStock: 50,
    });

    expect(created.id).toBeDefined();
    const stored = inMemoryStore.get(`supplies/${created.id}`);
    expect(stored.packageQuantity).toBe(250);
    expect(stored.purchasePrice).toBe(62.5);
    expect(stored.shippingCost).toBe(12.5);
    expect(stored.unitCost).toBe(0.3);
  });

  it('calcula custo unitário corretamente mesmo quando frete é zero e quantidade é arbitrária', async () => {
    const created = await firebasePricingService.createSupply({
      name: 'Ilhós Dourado nº 54',
      category: 'outros',
      packageQuantity: 1000,
      unit: 'unidade',
      purchasePrice: 45.0,
      shippingCost: 0,
      unitCost: 45.0 / 1000,
      currentStock: 1000,
      minStock: 100,
    });

    const stored = inMemoryStore.get(`supplies/${created.id}`);
    expect(stored.packageQuantity).toBe(1000);
    expect(stored.unitCost).toBe(0.045);
  });
});

describe('Frente B (P0-2): Estorno de compra com restauração de custo e histórico líquido', () => {
  beforeEach(() => {
    inMemoryStore.clear();
  });

  it('reprodução P0-2: insumo com 10 folhas a R$ 6, compra 5 por R$ 40 (R$ 8/un), ao estornar volta estoque para 10 e custo para R$ 6', async () => {
    inMemoryStore.set('supplies/supp-tag-paper', {
      name: 'Papel Especial',
      category: 'papeis',
      supplier: 'Fornecedor Inicial',
      lastPurchaseDate: '2026-12-01',
      packageQuantity: 10,
      purchasePrice: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
      currentStock: 10,
      minStock: 2,
      needsReorder: false,
      unit: 'folha',
      userId: 'user-123',
    });

    const purchase = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'p02-new',
      supplyId: 'supp-tag-paper',
      supplyName: 'Papel Especial',
      category: 'papeis',
      date: '2026-12-20',
      store: 'Fornecedor Caro',
      quantity: 5,
      unit: 'folha',
      price: 40,
      shippingCost: 0,
      totalPrice: 40,
      unitCost: 8,
    });

    expect(inMemoryStore.get('supplies/supp-tag-paper').currentStock).toBe(15);
    expect(inMemoryStore.get('supplies/supp-tag-paper').unitCost).toBe(8);

    const cancelResult = await firebasePricingService.cancelPurchaseRecord(purchase.id, {
      reason: 'Estorno validação P0-2',
    });

    expect(cancelResult.success).toBe(true);
    expect(cancelResult.revertedQuantity).toBe(5);
    expect(cancelResult.costRestored).toBe(true);

    const restored = inMemoryStore.get('supplies/supp-tag-paper');
    expect(restored.currentStock).toBe(10);
    expect(restored.unitCost).toBe(6);
    expect(restored.purchasePrice).toBe(60);
    expect(restored.totalPrice).toBe(60);
    expect(restored.packageQuantity).toBe(10);
    expect(restored.supplier).toBe('Fornecedor Inicial');
    expect(restored.lastPurchaseDate).toBe('2026-12-01');
  });

  it('estorno fora de ordem cronológica: A (R$ 6), B (R$ 8) -> estornar A mantém custo de B (R$ 8); estornar B restaura pré-A (R$ 5)', async () => {
    inMemoryStore.set('supplies/supp-chrono', {
      name: 'Papel Offset',
      category: 'papeis',
      supplier: 'Loja Base',
      lastPurchaseDate: '2026-11-01',
      packageQuantity: 10,
      purchasePrice: 50,
      shippingCost: 0,
      totalPrice: 50,
      unitCost: 5,
      currentStock: 10,
      minStock: 2,
      unit: 'folha',
      userId: 'user-123',
    });

    const pA = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'chrono-a',
      supplyId: 'supp-chrono',
      supplyName: 'Papel Offset',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      unit: 'folha',
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
    });

    const pB = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'chrono-b',
      supplyId: 'supp-chrono',
      supplyName: 'Papel Offset',
      category: 'papeis',
      date: '2026-12-15',
      store: 'Loja B',
      quantity: 5,
      unit: 'folha',
      price: 40,
      shippingCost: 0,
      totalPrice: 40,
      unitCost: 8,
    });

    // Estorna A (mais antiga) primeiro: B continua ativa e mais recente -> custo fica R$ 8
    await firebasePricingService.cancelPurchaseRecord(pA.id);
    let supply = inMemoryStore.get('supplies/supp-chrono');
    expect(supply.currentStock).toBe(15);
    expect(supply.unitCost).toBe(8);
    expect(supply.supplier).toBe('Loja B');

    // Agora estorna B (mais recente): não restam compras ativas -> restaura estado base pré-A (R$ 5)
    await firebasePricingService.cancelPurchaseRecord(pB.id);
    supply = inMemoryStore.get('supplies/supp-chrono');
    expect(supply.currentStock).toBe(10);
    expect(supply.unitCost).toBe(5);
    expect(supply.supplier).toBe('Loja Base');
    expect(supply.lastPurchaseDate).toBe('2026-11-01');
  });

  it('estorno da compra mais recente com outra compra ativa anterior volta exatamente para a compra ativa mais recente', async () => {
    inMemoryStore.set('supplies/supp-seq', {
      name: 'Vinil Holográfico',
      category: 'vinis',
      unit: 'metro',
      currentStock: 0,
      packageQuantity: 1,
      purchasePrice: 0,
      shippingCost: 0,
      totalPrice: 0,
      unitCost: 0,
      userId: 'user-123',
    });

    await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'seq-1',
      supplyId: 'supp-seq',
      supplyName: 'Vinil Holográfico',
      category: 'vinis',
      date: '2026-12-05',
      store: 'Fornecedor 1',
      quantity: 10,
      unit: 'metro',
      price: 50,
      shippingCost: 10,
      totalPrice: 60,
      unitCost: 6,
    });

    const p2 = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'seq-2',
      supplyId: 'supp-seq',
      supplyName: 'Vinil Holográfico',
      category: 'vinis',
      date: '2026-12-20',
      store: 'Fornecedor 2',
      quantity: 5,
      unit: 'metro',
      price: 45,
      shippingCost: 5,
      totalPrice: 50,
      unitCost: 10,
    });

    await firebasePricingService.cancelPurchaseRecord(p2.id);
    const supply = inMemoryStore.get('supplies/supp-seq');
    expect(supply.currentStock).toBe(10);
    expect(supply.unitCost).toBe(6);
    expect(supply.purchasePrice).toBe(50);
    expect(supply.shippingCost).toBe(10);
    expect(supply.totalPrice).toBe(60);
    expect(supply.packageQuantity).toBe(10);
    expect(supply.supplier).toBe('Fornecedor 1');
    expect(supply.lastPurchaseDate).toBe('2026-12-05');
  });

  it('registro legado sem previousSupplyState e sem outra compra ativa preserva custo sem zerar', async () => {
    inMemoryStore.set('supplies/supp-legacy', {
      name: 'Papel Legado',
      category: 'papeis',
      unitCost: 7.5,
      purchasePrice: 75,
      packageQuantity: 10,
      currentStock: 15,
      minStock: 2,
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/legacy-p1', {
      supplyId: 'supp-legacy',
      supplyName: 'Papel Legado',
      category: 'papeis',
      date: '2026-11-10',
      quantity: 5,
      price: 37.5,
      shippingCost: 0,
      totalPrice: 37.5,
      unitCost: 7.5,
      status: 'active',
      userId: 'user-123',
    });

    const result = await firebasePricingService.cancelPurchaseRecord('legacy-p1');
    expect(result.success).toBe(true);
    expect(result.revertedQuantity).toBe(5);
    expect(result.costRestored).toBe(false);

    const supply = inMemoryStore.get('supplies/supp-legacy');
    expect(supply.currentStock).toBe(10);
    expect(supply.unitCost).toBe(7.5);
  });

  it('P2-6: createSupplyWithInitialPurchase cria insumo e compra inicial atomicamente sem duplicar estoque e com idempotência', async () => {
    const payload = {
      idempotencyKey: 'init-paper-1',
      supply: {
        name: 'Papel Color Plus 180g',
        category: 'papeis' as const,
        packageQuantity: 50,
        unit: 'folha' as const,
        purchasePrice: 40,
        shippingCost: 10,
        unitCost: 1,
        currentStock: 50,
        minStock: 10,
        supplier: 'Kalunga',
        lastPurchaseDate: '2026-12-24',
      },
    };

    const first = await firebasePricingService.createSupplyWithInitialPurchase(payload);
    expect(first.supply.currentStock).toBe(50);
    expect(first.purchase.quantity).toBe(50);
    expect(first.purchase.totalPrice).toBe(50);
    expect(first.purchase.unitCost).toBe(1);

    // Retry idempotente não cria segundo insumo nem duplica estoque
    const second = await firebasePricingService.createSupplyWithInitialPurchase(payload);
    expect(second.purchase.id).toBe(first.purchase.id);
    expect(inMemoryStore.get(`supplies/${first.supply.id}`).currentStock).toBe(50);

    let supplyCount = 0;
    let purchaseCount = 0;
    for (const key of inMemoryStore.keys()) {
      if (key.startsWith('supplies/')) supplyCount++;
      if (key.startsWith('purchaseHistory/')) purchaseCount++;
    }
    expect(supplyCount).toBe(1);
    expect(purchaseCount).toBe(1);
  });

  it('Codex P2: excluir compra cancelada A reaponta previousSupplyState de B para o custo-base (R$ 5, não R$ 6)', async () => {
    inMemoryStore.set('supplies/supp-chain', {
      name: 'Papel Cadeia',
      category: 'papeis',
      supplier: 'Loja Base',
      lastPurchaseDate: '2026-11-01',
      packageQuantity: 10,
      purchasePrice: 50,
      shippingCost: 0,
      totalPrice: 50,
      unitCost: 5,
      currentStock: 10,
      unit: 'folha',
      userId: 'user-123',
    });

    const pA = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'chain-a',
      supplyId: 'supp-chain',
      supplyName: 'Papel Cadeia',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      unit: 'folha',
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
    });

    const pB = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'chain-b',
      supplyId: 'supp-chain',
      supplyName: 'Papel Cadeia',
      category: 'papeis',
      date: '2026-12-15',
      store: 'Loja B',
      quantity: 5,
      unit: 'folha',
      price: 40,
      shippingCost: 0,
      totalPrice: 40,
      unitCost: 8,
    });

    await firebasePricingService.cancelPurchaseRecord(pA.id);
    await firebasePricingService.deletePurchaseRecord(pA.id);
    await firebasePricingService.cancelPurchaseRecord(pB.id);

    const supply = inMemoryStore.get('supplies/supp-chain');
    expect(supply.currentStock).toBe(10);
    expect(supply.unitCost).toBe(5);
    expect(supply.supplier).toBe('Loja Base');
  });

  it('Codex P1: revalida lastPurchaseId dentro da transação quando surge compra concorrente após o pré-lookup', async () => {
    inMemoryStore.set('supplies/supp-conc', {
      name: 'Papel Concorrência',
      category: 'papeis',
      unitCost: 6,
      purchasePrice: 60,
      totalPrice: 60,
      packageQuantity: 10,
      currentStock: 10,
      lastPurchaseId: 'conc-a',
      unit: 'folha',
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/conc-a', {
      supplyId: 'supp-conc',
      supplyName: 'Papel Concorrência',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
      status: 'active',
      userId: 'user-123',
      previousSupplyState: {
        unitCost: 5,
        purchasePrice: 50,
        shippingCost: 0,
        totalPrice: 50,
        packageQuantity: 10,
        supplier: 'Base',
        lastPurchaseDate: '2026-11-01',
        sourcePurchaseId: null,
      },
    });

    // Injeta compra concorrente C entre o primeiro getDocs e o runTransaction
    const { getDocs } = await import('firebase/firestore');
    const origImpl = vi.mocked(getDocs).getMockImplementation()!;
    let injected = false;
    vi.mocked(getDocs).mockImplementationOnce(async (q: any) => {
      const res = await origImpl(q);
      if (!injected) {
        injected = true;
        inMemoryStore.set('purchaseHistory/conc-c', {
          supplyId: 'supp-conc',
          supplyName: 'Papel Concorrência',
          category: 'papeis',
          date: '2026-12-20',
          store: 'Loja C',
          quantity: 5,
          price: 45,
          shippingCost: 0,
          totalPrice: 45,
          unitCost: 9,
          status: 'active',
          userId: 'user-123',
          previousSupplyState: {
            unitCost: 6,
            purchasePrice: 60,
            shippingCost: 0,
            totalPrice: 60,
            packageQuantity: 10,
            supplier: 'Loja A',
            lastPurchaseDate: '2026-12-01',
            sourcePurchaseId: 'conc-a',
          },
        });
        inMemoryStore.set('supplies/supp-conc', {
          ...inMemoryStore.get('supplies/supp-conc'),
          currentStock: 15,
          unitCost: 9,
          lastPurchaseId: 'conc-c',
        });
      }
      return res;
    });

    await firebasePricingService.cancelPurchaseRecord('conc-a');
    const supply = inMemoryStore.get('supplies/supp-conc');
    expect(supply.currentStock).toBe(5);
    expect(supply.unitCost).toBe(9);
    expect(supply.lastPurchaseId).toBe('conc-c');
  });

  it('Codex P2: excluir fisicamente a última compra B atualiza lastPurchaseId e não bloqueia estornar A', async () => {
    inMemoryStore.set('supplies/supp-del-last', {
      name: 'Papel Exclusão Última',
      category: 'papeis',
      supplier: 'Base',
      lastPurchaseDate: '2026-11-01',
      packageQuantity: 10,
      purchasePrice: 50,
      shippingCost: 0,
      totalPrice: 50,
      unitCost: 5,
      currentStock: 10,
      unit: 'folha',
      userId: 'user-123',
    });

    const pA = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'dl-a',
      supplyId: 'supp-del-last',
      supplyName: 'Papel Exclusão Última',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      unit: 'folha',
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
    });

    const pB = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'dl-b',
      supplyId: 'supp-del-last',
      supplyName: 'Papel Exclusão Última',
      category: 'papeis',
      date: '2026-12-15',
      store: 'Loja B',
      quantity: 5,
      unit: 'folha',
      price: 40,
      shippingCost: 0,
      totalPrice: 40,
      unitCost: 8,
    });

    await firebasePricingService.deletePurchaseRecord(pB.id);
    expect(inMemoryStore.get('supplies/supp-del-last').lastPurchaseId).toBe(pA.id);

    const cancelA = await firebasePricingService.cancelPurchaseRecord(pA.id);
    expect(cancelA.success).toBe(true);
    expect(inMemoryStore.get('supplies/supp-del-last').unitCost).toBe(5);
  });

  it('Codex P2: deletePurchaseRecord revalida compras dependentes concorrentes antes de excluir A', async () => {
    inMemoryStore.set('supplies/supp-del-conc', {
      name: 'Papel Delete Conc',
      category: 'papeis',
      supplier: 'Loja A',
      lastPurchaseDate: '2026-12-01',
      lastPurchaseId: 'del-conc-a',
      packageQuantity: 10,
      purchasePrice: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
      currentStock: 10,
      unit: 'folha',
      userId: 'user-123',
    });

    inMemoryStore.set('purchaseHistory/del-conc-a', {
      supplyId: 'supp-del-conc',
      supplyName: 'Papel Delete Conc',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
      status: 'cancelled',
      userId: 'user-123',
      previousSupplyState: {
        unitCost: 5,
        purchasePrice: 50,
        shippingCost: 0,
        totalPrice: 50,
        packageQuantity: 10,
        supplier: 'Base',
        lastPurchaseDate: '2026-11-01',
        sourcePurchaseId: null,
      },
    });

    const { getDocs } = await import('firebase/firestore');
    const origImpl = vi.mocked(getDocs).getMockImplementation()!;
    let injected = false;
    vi.mocked(getDocs).mockImplementationOnce(async (q: any) => {
      const res = await origImpl(q);
      if (!injected) {
        injected = true;
        inMemoryStore.set('purchaseHistory/del-conc-b', {
          supplyId: 'supp-del-conc',
          supplyName: 'Papel Delete Conc',
          category: 'papeis',
          date: '2026-12-15',
          store: 'Loja B',
          quantity: 5,
          price: 40,
          shippingCost: 0,
          totalPrice: 40,
          unitCost: 8,
          status: 'active',
          userId: 'user-123',
          previousSupplyState: {
            unitCost: 6,
            purchasePrice: 60,
            shippingCost: 0,
            totalPrice: 60,
            packageQuantity: 10,
            supplier: 'Loja A',
            lastPurchaseDate: '2026-12-01',
            sourcePurchaseId: 'del-conc-a',
          },
        });
        inMemoryStore.set('supplies/supp-del-conc', {
          ...inMemoryStore.get('supplies/supp-del-conc'),
          currentStock: 15,
          unitCost: 8,
          lastPurchaseId: 'del-conc-b',
        });
      }
      return res;
    });

    await firebasePricingService.deletePurchaseRecord('del-conc-a');
    expect(inMemoryStore.has('purchaseHistory/del-conc-a')).toBe(false);
    // B deve ter sido reapontada para Base (R$ 5), não para A (R$ 6)
    expect(inMemoryStore.get('purchaseHistory/del-conc-b').previousSupplyState.unitCost).toBe(5);
    expect(inMemoryStore.get('purchaseHistory/del-conc-b').previousSupplyState.sourcePurchaseId).toBeNull();
  });

  it('Codex P2: compra registrada em insumo de parceiro preserva userId do proprietário do insumo', async () => {
    inMemoryStore.set('supplies/supp-partner', {
      name: 'Papel Parceiro',
      category: 'papeis',
      supplier: 'Loja Base',
      lastPurchaseDate: '2026-11-01',
      packageQuantity: 10,
      purchasePrice: 50,
      shippingCost: 0,
      totalPrice: 50,
      unitCost: 5,
      currentStock: 10,
      unit: 'folha',
      userId: 'partner-uid-999',
    });

    const pA = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'pt-a',
      supplyId: 'supp-partner',
      supplyName: 'Papel Parceiro',
      category: 'papeis',
      date: '2026-12-01',
      store: 'Loja A',
      quantity: 10,
      unit: 'folha',
      price: 60,
      shippingCost: 0,
      totalPrice: 60,
      unitCost: 6,
    });

    const pB = await firebasePricingService.addPurchaseRecord({
      idempotencyKey: 'pt-b',
      supplyId: 'supp-partner',
      supplyName: 'Papel Parceiro',
      category: 'papeis',
      date: '2026-12-15',
      store: 'Loja B',
      quantity: 5,
      unit: 'folha',
      price: 40,
      shippingCost: 0,
      totalPrice: 40,
      unitCost: 8,
    });

    expect(pA.userId).toBe('partner-uid-999');
    expect(pB.userId).toBe('partner-uid-999');

    const resA = await firebasePricingService.cancelPurchaseRecord(pA.id);
    expect(resA.success).toBe(true);
    expect(inMemoryStore.get('supplies/supp-partner').unitCost).toBe(8);
  });
});
