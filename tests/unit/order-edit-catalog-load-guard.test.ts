/**
 * Guarda de corrida/limpeza do catálogo da edição de pedido (P2-2):
 * editar o pedido A (carga lenta), cancelar e editar o pedido B não pode
 * deixar a resposta tardia de A sobrescrever o catálogo de B, e erro de
 * carga não preserva catálogo anterior.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/firebase', () => ({
  app: {},
  auth: {},
  authPersistenceReady: Promise.resolve(),
  db: {},
  storage: {},
  functions: {},
  realtimeDb: {},
}));

const getProductsMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/firebaseProductService', () => ({
  firebaseProductService: { getProducts: getProductsMock },
}));

import { loadOrderEditCatalogProducts } from '../../src/app/components/OrderDetailsDialog';
import type { Product } from '../../src/app/types';

const product = (id: string, name: string): Product => ({
  id,
  userId: 'user-1',
  name,
  unitPrice: 10,
  createdAt: '2026-01-01T00:00:00.000Z',
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  getProductsMock.mockReset();
});

describe('loadOrderEditCatalogProducts — guarda de corrida do catálogo da edição', () => {
  it('entrega os produtos quando a carga conclui ainda ativa', async () => {
    const d = deferred<Product[]>();
    getProductsMock.mockReturnValue(d.promise);
    const onLoad = vi.fn();
    loadOrderEditCatalogProducts('user-1', { onLoad });
    d.resolve([product('a', 'Produto A')]);
    await flush();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad.mock.calls[0][0][0].name).toBe('Produto A');
  });

  it('resposta tardia do pedido A (cancelado) NÃO sobrescreve o catálogo do pedido B', async () => {
    const dA = deferred<Product[]>();
    const dB = deferred<Product[]>();
    getProductsMock.mockReturnValueOnce(dA.promise).mockReturnValueOnce(dB.promise);

    const onLoadA = vi.fn();
    const cancelA = loadOrderEditCatalogProducts('user-a', { onLoad: onLoadA });
    const onLoadB = vi.fn();
    loadOrderEditCatalogProducts('user-b', { onLoad: onLoadB });

    cancelA(); // saiu da edição de A e abriu a de B
    dB.resolve([product('b', 'Produto B')]);
    await flush();
    dA.resolve([product('a', 'Produto A')]); // A responde por último
    await flush();

    expect(onLoadA).not.toHaveBeenCalled();
    expect(onLoadB).toHaveBeenCalledTimes(1);
    expect(onLoadB.mock.calls[0][0][0].name).toBe('Produto B');
  });

  it('erro de carga ativa chama onError (não preserva catálogo anterior em silêncio)', async () => {
    const d = deferred<Product[]>();
    getProductsMock.mockReturnValue(d.promise);
    const onLoad = vi.fn();
    const onError = vi.fn();
    loadOrderEditCatalogProducts('user-1', { onLoad, onError });
    d.reject(new Error('firestore indisponível'));
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onLoad).not.toHaveBeenCalled();
  });

  it('erro tardio após o cancelamento é ignorado', async () => {
    const d = deferred<Product[]>();
    getProductsMock.mockReturnValue(d.promise);
    const onError = vi.fn();
    const cancel = loadOrderEditCatalogProducts('user-1', { onLoad: vi.fn(), onError });
    cancel();
    d.reject(new Error('tarde demais'));
    await flush();
    expect(onError).not.toHaveBeenCalled();
  });
});
