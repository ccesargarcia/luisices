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
            doc: (id: string) => ({ id }),
          };
        }

        if (collectionName === 'storeSettings') {
          return {
            doc: () => ({
              get: async () => ({
                exists: migrationState.settings[environment].exists,
                data: () => migrationState.settings[environment].data,
              }),
              set: async (data: unknown) => {
                migrationState.writes.push({ kind: 'firestore-document-set', detail: data });
              },
            }),
          };
        }

        throw new Error(`Coleção inesperada no harness: ${collectionName}`);
      },
      batch: () => ({
        set: (_reference: unknown, data: unknown) => {
          migrationState.writes.push({ kind: 'firestore-batch-set', detail: data });
        },
        commit: async () => {
          migrationState.writes.push({ kind: 'firestore-batch-commit' });
        },
      }),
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
});
