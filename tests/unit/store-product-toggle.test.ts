import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const batchUpdate = vi.fn();
  const batchSet = vi.fn();
  const batchCommit = vi.fn().mockResolvedValue(undefined);
  return {
    updateDoc: vi.fn().mockResolvedValue(undefined),
    setDoc: vi.fn().mockResolvedValue(undefined),
    writeBatch: vi.fn(() => ({
      update: batchUpdate,
      set: batchSet,
      delete: vi.fn(),
      commit: batchCommit,
    })),
    batchUpdate,
    batchSet,
    batchCommit,
    // Sentinela do incremento atômico (FieldValue.increment): prova que a
    // versão sobe por incremento do servidor, não por valor calculado.
    increment: (n: number) => ({ __incrementSentinel: n }),
    doc: vi.fn((_db: unknown, ...parts: string[]) => ({ id: parts.at(-1), path: parts.join('/') })),
    collection: vi.fn((_db: unknown, name: string) => ({ name })),
  };
});

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'owner-1' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  addDoc: vi.fn(),
  getDoc: vi.fn(),
  deleteDoc: vi.fn(),
  setDoc: mocks.setDoc,
  getDocs: vi.fn(),
  updateDoc: mocks.updateDoc,
  onSnapshot: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  Timestamp: { now: () => 'mock-timestamp' },
  writeBatch: mocks.writeBatch,
  increment: mocks.increment,
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {
    uploadStoreProductPhoto: vi.fn(),
  },
}));

vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

const SETTINGS_INCREMENT = [
  expect.objectContaining({ path: 'storeSettings/public' }),
  { catalogVersion: { __incrementSentinel: 1 } },
  { merge: true },
] as const;

describe('firebaseStoreProductService toggle active/status consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.batchCommit.mockResolvedValue(undefined);
  });

  it('toggleStoreProductActive updates both active and status to hidden when deactivating', async () => {
    await firebaseStoreProductService.toggleStoreProductActive('prod-1', false);

    // Escrita do produto e incremento da versão no MESMO batch (Fase 1 —
    // status em tempo real): nada de updateDoc + bump separado depois.
    expect(mocks.writeBatch).toHaveBeenCalledTimes(1);
    expect(mocks.batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'storeProducts/prod-1' }),
      expect.objectContaining({
        active: false,
        status: 'hidden',
        updatedAt: 'mock-timestamp',
      }),
    );
    expect(mocks.batchSet).toHaveBeenCalledWith(...SETTINGS_INCREMENT);
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('toggleStoreProductActive updates both active and status to active when activating', async () => {
    await firebaseStoreProductService.toggleStoreProductActive('prod-2', true);

    expect(mocks.batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'storeProducts/prod-2' }),
      expect.objectContaining({
        active: true,
        status: 'active',
        updatedAt: 'mock-timestamp',
      }),
    );
    expect(mocks.batchSet).toHaveBeenCalledWith(...SETTINGS_INCREMENT);
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('bulkToggleActive updates both active and status for all ids when deactivating', async () => {
    await firebaseStoreProductService.bulkToggleActive(['prod-1', 'prod-2'], false);

    expect(mocks.writeBatch).toHaveBeenCalledTimes(1);
    expect(mocks.batchUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.batchUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path: 'storeProducts/prod-1' }),
      expect.objectContaining({
        active: false,
        status: 'hidden',
        updatedAt: 'mock-timestamp',
      }),
    );
    expect(mocks.batchUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: 'storeProducts/prod-2' }),
      expect.objectContaining({
        active: false,
        status: 'hidden',
        updatedAt: 'mock-timestamp',
      }),
    );
    expect(mocks.batchSet).toHaveBeenCalledTimes(1);
    expect(mocks.batchSet).toHaveBeenCalledWith(...SETTINGS_INCREMENT);
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('bulkToggleActive updates both active and status for all ids when activating', async () => {
    await firebaseStoreProductService.bulkToggleActive(['prod-3'], true);

    expect(mocks.batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'storeProducts/prod-3' }),
      expect.objectContaining({
        active: true,
        status: 'active',
        updatedAt: 'mock-timestamp',
      }),
    );
    expect(mocks.batchSet).toHaveBeenCalledWith(...SETTINGS_INCREMENT);
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
  });

  it('bulkToggleActive does nothing when ids list is empty', async () => {
    await firebaseStoreProductService.bulkToggleActive([], false);

    expect(mocks.writeBatch).not.toHaveBeenCalled();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
  });
});
