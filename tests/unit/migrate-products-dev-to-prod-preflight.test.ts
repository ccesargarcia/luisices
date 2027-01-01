import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const migrationState = vi.hoisted(() => ({
  tombstones: {
    dev: [] as string[],
    prod: [] as string[],
  },
  storeProducts: {
    dev: [] as Array<{ id: string; data: Record<string, unknown> }>,
    prod: [] as Array<{ id: string; data: Record<string, unknown> }>,
  },
  internalProducts: {
    dev: [] as Array<{ id: string; data: Record<string, unknown> }>,
    prod: [] as Array<{ id: string; data: Record<string, unknown> }>,
  },
  failInternalProductsCommit: false,
  settings: {
    dev: { exists: true, data: { catalogStoreName: 'Ateliê Dev' } },
    prod: { exists: false, data: {} },
  },
  storageFiles: {
    dev: [] as Array<{ name: string }>,
    prod: [] as Array<{ name: string }>,
  },
  writes: [] as Array<{ kind: string; detail?: unknown }>,
}));

vi.mock('firebase-admin/app', () => ({
  cert: (value: unknown) => value,
  initializeApp: (_config: unknown, name: string) => ({ name }),
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: (app: { name: string }) => {
    const environment = app.name === 'devApp' ? 'dev' : 'prod';
    return {
      collection: (collectionName: string) => {
        if (collectionName === 'storeProductGalleryTombstones') {
          return {
            get: async () => ({
              docs: migrationState.tombstones[environment].map((storagePath) => ({
                data: () => ({ storagePath }),
              })),
            }),
          };
        }

        if (collectionName === 'storeProducts') {
          return {
            get: async () => ({
              docs: migrationState.storeProducts[environment].map(({ id, data }) => ({
                id,
                data: () => data,
              })),
            }),
            doc: (id: string) => ({ id, path: `storeProducts/${id}` }),
          };
        }

        if (collectionName === 'products') {
          return {
            get: async () => ({
              docs: migrationState.internalProducts[environment].map(({ id, data }) => ({
                id,
                data: () => data,
              })),
            }),
            doc: (id: string) => ({ id, path: `products/${id}` }),
          };
        }

        if (collectionName === 'storeSettings') {
          return {
            doc: () => ({
              path: 'storeSettings/public',
              get: async () => ({
                exists: migrationState.settings[environment].exists,
                data: () => migrationState.settings[environment].data,
              }),
              set: async (data: Record<string, unknown>) => {
                migrationState.writes.push({ kind: 'firestore-document-set', detail: data });
                migrationState.settings[environment] = {
                  exists: true,
                  data: { ...migrationState.settings[environment].data, ...data },
                };
              },
            }),
          };
        }

        throw new Error(`Coleção inesperada no harness: ${collectionName}`);
      },
      batch: () => {
        const refPaths: string[] = [];
        return {
          set: (reference: { path?: string }, data: unknown) => {
            if (typeof reference?.path === 'string') refPaths.push(reference.path);
            migrationState.writes.push({ kind: 'firestore-batch-set', detail: data });
          },
          commit: async () => {
            if (
              migrationState.failInternalProductsCommit
              && refPaths.some((path) => path.startsWith('products/'))
            ) {
              throw new Error('Falha simulada no commit do catálogo interno (products)');
            }
            migrationState.writes.push({ kind: 'firestore-batch-commit' });
          },
        };
      },
      runTransaction: async (updateFunction: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          get: async (reference: { path?: string }) => {
            if (reference?.path === 'storeSettings/public') {
              return {
                exists: migrationState.settings[environment].exists,
                data: () => migrationState.settings[environment].data,
              };
            }
            throw new Error(`Referência inesperada na transação: ${String(reference?.path)}`);
          },
          set: (reference: { path?: string }, data: Record<string, unknown>) => {
            migrationState.writes.push({ kind: 'firestore-transaction-set', detail: data });
            if (reference?.path === 'storeSettings/public') {
              migrationState.settings[environment] = {
                exists: true,
                data: { ...migrationState.settings[environment].data, ...data },
              };
            }
          },
        };
        return updateFunction(tx);
      },
    };
  },
}));

vi.mock('firebase-admin/storage', () => ({
  getStorage: (app: { name: string }) => {
    const environment = app.name === 'devApp' ? 'dev' : 'prod';
    return {
      bucket: () => ({
        getFiles: async ({ prefix }: { prefix: string }) => [
          migrationState.storageFiles[environment].filter((file) => file.name.startsWith(prefix)),
        ],
        file: (name: string) => ({
          save: async () => {
            migrationState.writes.push({ kind: 'storage-save', detail: name });
          },
        }),
      }),
    };
  },
}));

vi.mock('sharp', () => ({
  default: vi.fn(),
}));

describe('preflight da migração Dev → Prod da galeria', () => {
  beforeEach(() => {
    vi.resetModules();
    migrationState.tombstones.dev = [];
    migrationState.tombstones.prod = [];
    migrationState.storeProducts.dev = [{ id: 'product-1', data: { name: 'Produto válido', images: [] } }];
    migrationState.storeProducts.prod = [];
    migrationState.internalProducts.dev = [];
    migrationState.internalProducts.prod = [];
    migrationState.failInternalProductsCommit = false;
    migrationState.settings.dev = { exists: true, data: { catalogStoreName: 'Ateliê Dev' } };
    migrationState.settings.prod = { exists: false, data: {} };
    migrationState.storageFiles.dev = [];
    migrationState.storageFiles.prod = [];
    migrationState.writes = [];

    vi.stubEnv('DRY_RUN', 'false');
    vi.stubEnv('OPTIMIZE_IMAGES', 'false');
    vi.stubEnv('MIGRATE_STORAGE_FILES', 'true');
    vi.stubEnv('MIGRATE_STORE_SETTINGS', 'true');
    vi.stubEnv('MIGRATE_STORE_PRODUCTS', 'true');
    vi.stubEnv('MIGRATE_INTERNAL_PRODUCTS', 'false');
    vi.stubEnv('STORE_PRODUCT_GALLERY_WRITE_FREEZE_CONFIRMED', 'true');
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_DEV', JSON.stringify({ project_id: 'luisices-dev' }));
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_PROD', JSON.stringify({ project_id: 'papelaria-dashboard' }));

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('exige confirmação de janela sem gravações na galeria antes de qualquer preflight ou escrita', async () => {
    vi.stubEnv('STORE_PRODUCT_GALLERY_WRITE_FREEZE_CONFIRMED', 'false');

    await expect(import('../../scripts/migrate-products-dev-to-prod.mjs'))
      .rejects.toThrow(/pause gravações da galeria em Dev e Prod/);

    expect(migrationState.writes).toEqual([]);
  });

  it.each(['dev', 'prod'] as const)(
    'aborta sem gravar no destino quando o objeto só está tombstonado em %s',
    async (tombstoneEnvironment) => {
      const storagePath = 'store/products/product-1/gallery-photo.webp';
      migrationState.tombstones[tombstoneEnvironment] = [storagePath];
      migrationState.storageFiles.dev = [{ name: storagePath }];

      const outcome = await import('../../scripts/migrate-products-dev-to-prod.mjs')
        .then(() => ({ completed: true, error: null as unknown }), (error: unknown) => ({ completed: false, error }));
      const preflightRejected = !outcome.completed
        && /path de produto .* está tombstonado/.test(String((outcome.error as Error)?.message));
      expect({ preflightRejected, writes: migrationState.writes.map(({ kind }) => kind) })
        .toEqual({ preflightRejected: true, writes: [] });
    },
  );

  // Item 21, outro lado da trava (re-review da PR #505): a cópia omite a
  // versão de dev, mas a migração precisa PUBLICAR um incremento
  // monotônico calculado do valor atual do DESTINO ao concluir — senão a
  // borda e as vitrines abertas seguem no token antigo pra sempre.
  describe('publicação da catalogVersion do destino', () => {
    const publishedVersion = () => {
      const write = migrationState.writes.find(({ kind }) => kind === 'firestore-transaction-set');
      return (write?.detail as { catalogVersion?: number } | undefined)?.catalogVersion;
    };
    const transactionWrites = () => migrationState.writes.filter(({ kind }) => kind === 'firestore-transaction-set');

    it('destino com 500 e dev com versão MENOR: publica derivada do destino, nunca a de dev', async () => {
      migrationState.settings.dev = { exists: true, data: { catalogStoreName: 'Ateliê Dev', catalogVersion: 5 } };
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      const published = publishedVersion();
      expect(published).toBeGreaterThan(500);
      expect(published).not.toBe(5);
      expect(migrationState.settings.prod.data.catalogVersion).toBe(published);
      // A trava original segue: a cópia de settings NÃO carrega a versão de dev.
      const settingsCopy = migrationState.writes.find(({ kind }) => kind === 'firestore-document-set');
      expect(settingsCopy?.detail as Record<string, unknown>).not.toHaveProperty('catalogVersion');
      expect(transactionWrites()).toHaveLength(1);
    });

    it('destino com 500 e dev com versão MAIOR: publica derivada do destino, nunca a de dev', async () => {
      const devVersion = Date.now() + 1_000_000_000_000;
      migrationState.settings.dev = { exists: true, data: { catalogStoreName: 'Ateliê Dev', catalogVersion: devVersion } };
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      const published = publishedVersion();
      expect(published).toBeGreaterThan(500);
      expect(published).toBeLessThan(devVersion);
      expect(published).toBeLessThanOrEqual(Date.now());
      expect(migrationState.settings.prod.data.catalogVersion).toBe(published);
    });

    it('destino sem versão: nasce válida pela fórmula dos escritores (max(now, 1))', async () => {
      const before = Date.now();
      await import('../../scripts/migrate-products-dev-to-prod.mjs');
      const after = Date.now();

      const published = publishedVersion();
      expect(published).toBeGreaterThanOrEqual(before);
      expect(published).toBeLessThanOrEqual(after);
    });

    it('só settings (sem produtos da vitrine): publica igual', async () => {
      vi.stubEnv('MIGRATE_STORE_PRODUCTS', 'false');
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      expect(publishedVersion()).toBeGreaterThan(500);
      expect(transactionWrites()).toHaveLength(1);
    });

    it('só produtos da vitrine (sem settings): publica igual', async () => {
      vi.stubEnv('MIGRATE_STORE_SETTINGS', 'false');
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      expect(publishedVersion()).toBeGreaterThan(500);
      expect(transactionWrites()).toHaveLength(1);
    });

    it('dry-run: não publica (e não grava nada)', async () => {
      vi.stubEnv('DRY_RUN', 'true');
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      expect(transactionWrites()).toHaveLength(0);
      expect(migrationState.writes).toEqual([]);
      expect(migrationState.settings.prod.data.catalogVersion).toBe(500);
    });

    it('trava original segue: galleryRevision e catalogVersion de dev fora da cópia dos produtos', async () => {
      migrationState.storeProducts.dev = [{
        id: 'product-1',
        data: { name: 'Produto', images: [], galleryRevision: 9, catalogVersion: 7 },
      }];

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      const productCopy = migrationState.writes.find(({ kind }) => kind === 'firestore-batch-set');
      expect(productCopy?.detail as Record<string, unknown>).not.toHaveProperty('galleryRevision');
      expect(productCopy?.detail as Record<string, unknown>).not.toHaveProperty('catalogVersion');
    });

    // Re-review seguinte da PR #505: settings e storeProducts já
    // gravados, mas o commit do catálogo interno (products) — etapa
    // posterior e independente — falha. A publicação da versão precisa
    // acontecer mesmo assim (finalização protegida guiada pelas flags
    // de escrita), SEM mascarar o erro da etapa que falhou.
    it('commit do catálogo interno falha depois das gravações da vitrine: publica a versão E mantém o erro visível', async () => {
      vi.stubEnv('MIGRATE_INTERNAL_PRODUCTS', 'true');
      migrationState.internalProducts.dev = [{ id: 'internal-1', data: { name: 'Produto interno', unitPrice: 12 } }];
      migrationState.failInternalProductsCommit = true;
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      // As gravações da vitrine aconteceram (settings + storeProducts).
      expect(migrationState.writes.some(({ kind }) => kind === 'firestore-document-set')).toBe(true);
      expect(migrationState.writes.some(({ kind }) => kind === 'firestore-batch-set')).toBe(true);
      // A versão do destino É publicada, uma única vez, apesar da falha.
      const published = publishedVersion();
      expect(published).toBeGreaterThan(500);
      expect(transactionWrites()).toHaveLength(1);
      expect(migrationState.settings.prod.data.catalogVersion).toBe(published);
      // O erro da etapa que falhou NÃO é mascarado: exit 1 + erro visível.
      expect(exitSpy).toHaveBeenCalledWith(1);
      const errorOutput = vi.mocked(console.error).mock.calls.flat().map(String).join(' ');
      expect(errorOutput).toMatch(/Erro durante a migração/);
      expect(errorOutput).toMatch(/Falha simulada no commit do catálogo interno/);
    });

    it('sucesso com catálogo interno ligado: publica exatamente uma vez (sem bump duplo)', async () => {
      vi.stubEnv('MIGRATE_INTERNAL_PRODUCTS', 'true');
      migrationState.internalProducts.dev = [{ id: 'internal-1', data: { name: 'Produto interno', unitPrice: 12 } }];
      migrationState.settings.prod = { exists: true, data: { catalogVersion: 500 } };

      await import('../../scripts/migrate-products-dev-to-prod.mjs');

      expect(publishedVersion()).toBeGreaterThan(500);
      expect(transactionWrites()).toHaveLength(1);
    });
  });
});
