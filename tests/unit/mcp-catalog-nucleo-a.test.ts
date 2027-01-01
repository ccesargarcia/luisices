import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AiToolsExecutor } = require('../../functions/ai/tools.js');

/**
 * Pacote Núcleo A da release #499 — itens 1, 2+16, 6 e 7 (MCP catalogTools).
 * Fail-first: cada teste descreve o comportamento EXIGIDO; contra o código
 * anterior ele falha pelo motivo do item correspondente.
 */

const EDIT_SCOPE = { uid: 'u', active: true, permissions: { storeProducts: { edit: true, create: true } } };
const PROFILE = { role: 'user', active: true, permissions: { storeProducts: { edit: true, create: true } } };

function makeRecordsDb({ failTransactionCalls = new Set<number>() } = {}) {
  const records = new Map<string, any>();
  let transactionCalls = 0;
  const ref = (path: string) => ({
    path,
    id: path.split('/').pop() as string,
    get: async () => ({ exists: records.has(path), data: () => records.get(path) }),
  });
  const db = {
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ doc: (id?: string) => ref(`${name}/${id || 'new-prod-1'}`) }),
    runTransaction: async (fn: any) => {
      transactionCalls += 1;
      if (failTransactionCalls.has(transactionCalls)) {
        throw new Error('simulated lost idempotency receipt write');
      }
      return fn({
        get: async (r: any) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        set: (r: any, data: any, opts?: any) => {
          records.set(r.path, opts?.merge ? { ...records.get(r.path), ...data } : data);
        },
        update: (r: any, data: any) => records.set(r.path, { ...records.get(r.path), ...data }),
        create: (r: any, data: any) => {
          if (records.has(r.path)) throw Object.assign(new Error('already exists'), { code: 'already-exists' });
          records.set(r.path, data);
        },
      });
    },
  };
  return { db, records };
}

function seedGalleryDb(options?: { failTransactionCalls?: Set<number> }) {
  const { db, records } = makeRecordsDb(options);
  records.set('userProfiles/u', PROFILE);
  records.set('storeSettings/public', { catalogVersion: 5 });
  return { db, records };
}

describe('Núcleo A — item 1: normalizador de galeria do MCP alinhado ao front', () => {
  it('capa legada SÓ em photoUrl não some na troca de capa via MCP', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      photoUrl: 'https://images.example/capa-antiga.jpg',
      images: [],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/capa-nova.jpg',
      idempotencyKey: 'nucleo-a-photo-url-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    const urls = product.images.map((image: any) => image.url);
    expect(urls).toContain('https://images.example/capa-nova.jpg');
    // A capa antiga (que vivia só em photoUrl) continua na galeria.
    expect(urls).toContain('https://images.example/capa-antiga.jpg');
    expect(product.imageUrl).toBe('https://images.example/capa-nova.jpg');
  });

  it('capa crua persistida × pedido em forma CDN casa na MESMA entry (sem duplicar, sem travar)', async () => {
    const RAW = 'https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.firebasestorage.app/o/store%2Fproducts%2Fstore_product_s1_1700000000000.jpg?alt=media&token=tok-1';
    const CDN = 'https://cdn.luisices.com.br/store/products/store_product_s1_1700000000000.jpg';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u', imageUrl: RAW, images: [],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: CDN,
      idempotencyKey: 'nucleo-a-cdn-match-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    expect(product.images).toHaveLength(1);
    // A entry casada preserva a URL PERSISTIDA (crua), não a forma CDN pedida.
    expect(product.images[0].url).toBe(RAW);
    expect(product.images[0].id).not.toMatch(/^mcp-/);
    expect(product.imageUrl).toBe(RAW);
  });
});

describe('Núcleo A — item 1, célula residual: portão de URL do MCP idêntico ao do front (parse, não prefixo)', () => {
  // O front (firebaseStoreProductService.normalizeStoredGalleryImages) NÃO
  // tem portão de prefixo: qualquer string vira candidata e o ÚNICO filtro
  // é `new URL(url).protocol === 'https:'` — o parse normaliza o esquema.
  // O MCP tinha um `startsWith('https://')` prévio que descartava formas
  // que o front MANTÉM: a foto sumia da galeria commitada (veto do
  // revisor). A entry gravada preserva a string ORIGINAL, como no front.
  it('caso do revisor: entry string com esquema MAIÚSCULO sobrevive à troca de capa, na forma original', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: ['HTTPS://images.example/maiuscula.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/capa-nova.jpg',
      idempotencyKey: 'nucleo-a-esquema-maiusculo', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    const urls = product.images.map((image: any) => image.url);
    expect(urls).toContain('https://images.example/capa-nova.jpg');
    expect(urls).toContain('HTTPS://images.example/maiuscula.jpg');
    expect(product.imageUrl).toBe('https://images.example/capa-nova.jpg');
  });

  it('paridade (aceitas pelo front): esquema com espaços ao redor e `https:host` sem `//` também sobrevivem', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [' https://images.example/com-espaco.jpg ', 'https:images.example/sem-barras.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/capa-nova.jpg',
      idempotencyKey: 'nucleo-a-variantes-aceitas', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const urls = records.get('storeProducts/s1').images.map((image: any) => image.url);
    expect(urls).toContain(' https://images.example/com-espaco.jpg ');
    expect(urls).toContain('https:images.example/sem-barras.jpg');
  });

  it('paridade (rejeitadas pelo front): http, relativa e ftp NÃO entram na galeria commitada', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: ['http://images.example/http.jpg', 'fotos.example/relativa.jpg', 'ftp://images.example/ftp.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/capa-nova.jpg',
      idempotencyKey: 'nucleo-a-variantes-rejeitadas', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const urls = records.get('storeProducts/s1').images.map((image: any) => image.url);
    expect(urls).toEqual(['https://images.example/capa-nova.jpg']);
  });
});

describe('Núcleo A — item 1, célula C1 da re-review: match de capa apara os dois lados, como o front', () => {
  // O front casa a capa via toPublicCdnUrl, que faz TRIM dos dois lados
  // (src/app/utils/cdnUtils.ts). Depois da célula residual (C1), o
  // normalize do MCP preserva entries com espaços (' https://… ') em
  // paridade com o front — mas o match do MCP era "URL exata ∨ mesmo
  // caminho gerenciado", sem trim: a mesma foto EXTERNA persistida com
  // espaços × pedido limpo não casava e o commit DUPLICAVA a foto na
  // galeria (prova do revisor, ponta a ponta).
  it('caso do revisor: entry externa persistida COM ESPAÇOS × pedido limpo casa na entry persistida (sem duplicar)', async () => {
    const SPACED = ' https://images.example/a.jpg ';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [SPACED],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/a.jpg',
      idempotencyKey: 'nucleo-a-match-trim-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    expect(product.images).toHaveLength(1);
    // A entry casada preserva a forma PERSISTIDA (com espaços).
    expect(product.images[0].url).toBe(SPACED);
    expect(product.images[0].id).not.toMatch(/^mcp-/);
    expect(product.imageUrl).toBe(SPACED);
  });

  it('sentido inverso: pedido COM ESPAÇOS × entry persistida limpa casa na entry persistida', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: ['https://images.example/a.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: ' https://images.example/a.jpg ',
      idempotencyKey: 'nucleo-a-match-trim-2', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    expect(product.images).toHaveLength(1);
    expect(product.images[0].url).toBe('https://images.example/a.jpg');
    expect(product.images[0].id).not.toMatch(/^mcp-/);
    expect(product.imageUrl).toBe('https://images.example/a.jpg');
  });

  it('trim NÃO funde fotos diferentes: pedido de OUTRA foto × persistida com espaços entra como capa nova e a antiga fica', async () => {
    const SPACED = ' https://images.example/a.jpg ';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [SPACED],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/b.jpg',
      idempotencyKey: 'nucleo-a-match-trim-3', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const urls = records.get('storeProducts/s1').images.map((image: any) => image.url);
    expect(urls).toEqual(['https://images.example/b.jpg', SPACED]);
  });
});

describe('Núcleo A — item 1, célula final: match de capa considera a forma CRUA do pedido (espaço interno literal)', () => {
  // O normalize preserva, em paridade com o front, URL externa persistida
  // com ESPAÇO LITERAL INTERNO ('https://images.example/a b.jpg') e o core
  // a commita. Mas o pedido passa por cleanImageUrl, que devolve
  // parsed.toString() — o espaço vira '%20' — e o match (exata-aparada ∨
  // mesmo caminho gerenciado, nulo pra host externo) comparava a forma
  // CANONICALIZADA com a forma LITERAL persistida: a mesma foto pedida
  // com o mesmo texto NÃO casava e o commit DUPLICAVA a foto. O front
  // casa porque o isCover dele compara as formas cruas aparadas
  // (toPublicCdnUrl em host externo devolve a string aparada, sem
  // codificar). Correção: o match considera também a forma CRUA aparada
  // do pedido (args.imageUrl antes do cleanImageUrl). O que o
  // cleanImageUrl GRAVA pra foto NOVA não muda — só o match.
  it('caso novo: entry externa com ESPAÇO INTERNO × pedido com o mesmo texto casa na entry persistida (sem duplicar)', async () => {
    const SPACED = 'https://images.example/a b.jpg';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [SPACED, 'https://images.example/outra.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: SPACED,
      idempotencyKey: 'nucleo-a-match-espaco-interno-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    const urls = product.images.map((image: any) => image.url);
    expect(urls).toEqual([SPACED, 'https://images.example/outra.jpg']);
    // A entry casada preserva a forma PERSISTIDA (com o espaço literal).
    expect(product.images[0].id).not.toMatch(/^mcp-/);
    expect(product.imageUrl).toBe(SPACED);
  });

  it('mesma célula pela capa legada: imageUrl persistida com ESPAÇO INTERNO (sem images) × pedido idêntico não duplica', async () => {
    const SPACED = 'https://images.example/a b.jpg';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      imageUrl: SPACED,
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: SPACED,
      idempotencyKey: 'nucleo-a-match-espaco-interno-2', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const product = records.get('storeProducts/s1');
    const urls = product.images.map((image: any) => image.url);
    expect(urls).toEqual([SPACED]);
    expect(product.images[0].id).not.toMatch(/^mcp-/);
    expect(product.imageUrl).toBe(SPACED);
  });

  it('forma CRUA não funde fotos diferentes: pedido com espaço interno de OUTRA foto entra como capa nova canonicalizada', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: ['https://images.example/a b.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/c d.jpg',
      idempotencyKey: 'nucleo-a-match-espaco-interno-3', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const urls = records.get('storeProducts/s1').images.map((image: any) => image.url);
    // A foto nova entra na forma que o cleanImageUrl grava (%20) — a
    // correção é só no MATCH — e a antiga fica intacta.
    expect(urls).toEqual(['https://images.example/c%20d.jpg', 'https://images.example/a b.jpg']);
  });

  it('pedido que APARA PRA VAZIO = remoção de capa (cleanImageUrl devolve null)', async () => {
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: ['https://images.example/capa.jpg', 'https://images.example/outra.jpg'],
    });
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: '   ',
      idempotencyKey: 'nucleo-a-match-pedido-vazio', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    const urls = records.get('storeProducts/s1').images.map((image: any) => image.url);
    expect(urls).toEqual(['https://images.example/outra.jpg']);
  });
});

describe('Núcleo A — item 1, micro-correção 2: caminho gerenciado vazio NÃO é identidade de foto', () => {
  // managedStoragePathFromUrl devolve '' (não null) pra host gerenciado
  // quando o decode do caminho lança (percent-encoding quebrado) ou o
  // caminho é vazio. O match só filtrava null: '' === '' casava fotos
  // DIFERENTES e o commit engolia o pedido em silêncio — success: true
  // mantendo a capa errada e a foto pedida nunca entrava. Caminho vazio
  // é "sem caminho" nos dois lados: não pode casar pela perna do caminho.
  // Com o match corrigido, o pedido chega ao core como foto NOVA — e aí
  // quem decide é a guarda de legadas do core (assertLegacyManagedGalleryImages):
  // foto gerenciada legada NÃO-canônica que ainda não pertence ao produto
  // é rejeitada em voz alta ('invalid-argument'), sem gravar nada. Antes
  // da correção os dois casos abaixo devolviam success: true com a
  // galeria contendo SÓ a foto persistida (prova do fail-first).
  it('par do revisor: persistida %zz × pedido %qq NÃO fundem — nada é engolido em silêncio e o produto fica intacto', async () => {
    const PERSISTED = 'https://cdn.luisices.com.br/store/%zz.jpg';
    const REQUESTED = 'https://cdn-dev.luisices.com.br/store/%qq.jpg';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [PERSISTED],
    });
    const executor = new AiToolsExecutor({ db });
    await expect(executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: REQUESTED,
      idempotencyKey: 'nucleo-a-match-caminho-vazio-1', confirmed: true,
    }, EDIT_SCOPE)).rejects.toThrow('Uma foto gerenciada legada só pode ser preservada se já pertencer ao produto.');
    const product = records.get('storeProducts/s1');
    // Sem fusão e sem escrita parcial: a galeria segue só com a persistida.
    expect(product.images).toEqual([PERSISTED]);
    expect(product.galleryRevision).toBeUndefined();
  });

  it('variante raiz × raiz: URLs raiz de hosts gerenciados diferentes NÃO fundem pelo caminho vazio', async () => {
    const PERSISTED = 'https://cdn.luisices.com.br/';
    const REQUESTED = 'https://cdn-dev.luisices.com.br/';
    const { db, records } = seedGalleryDb();
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u',
      images: [PERSISTED],
    });
    const executor = new AiToolsExecutor({ db });
    await expect(executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: REQUESTED,
      idempotencyKey: 'nucleo-a-match-caminho-vazio-2', confirmed: true,
    }, EDIT_SCOPE)).rejects.toThrow('Uma foto gerenciada legada só pode ser preservada se já pertencer ao produto.');
    const product = records.get('storeProducts/s1');
    expect(product.images).toEqual([PERSISTED]);
    expect(product.galleryRevision).toBeUndefined();
  });
});

describe('Núcleo A — itens 2+16: retry do MCP consulta o recibo do core ANTES do produto', () => {
  it('produto deletado após commit aplicado + recibo MCP perdido → retry devolve o sucesso do recibo do core', async () => {
    // Transação 1 = commit do core (aplica). Transação 2 = recibo MCP (falha simulada).
    const { db, records } = seedGalleryDb({ failTransactionCalls: new Set([2]) });
    records.set('storeProducts/s1', {
      name: 'Produto', price: 10, userId: 'u', galleryRevision: 0,
      imageUrl: 'https://images.example/old.webp',
    });
    const executor = new AiToolsExecutor({ db });
    const args = {
      productId: 's1', imageUrl: 'https://images.example/new.webp',
      idempotencyKey: 'nucleo-a-retry-core-1', confirmed: true,
    };
    await expect(executor.executeUpdateStoreProduct(args, EDIT_SCOPE))
      .rejects.toThrow('simulated lost idempotency receipt write');
    // O commit da galeria foi aplicado e o recibo do core existe.
    expect(records.get('storeProducts/s1').galleryRevision).toBe(1);
    // O produto é excluído em seguida (app ou outro MCP).
    records.delete('storeProducts/s1');

    const result = await executor.executeUpdateStoreProduct(args, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    // O retry NÃO recriou o produto e fez backfill do recibo MCP.
    expect(records.has('storeProducts/s1')).toBe(false);
    const mcpReceipts = [...records.keys()].filter((key) => key.startsWith('mcpIdempotency/'));
    expect(mcpReceipts).toHaveLength(1);
    expect(records.get(mcpReceipts[0])).toMatchObject({ completed: true });
  });
});

describe('Núcleo A — item 6: bumpCatalogVersion monotônico no MCP', () => {
  it('toggle NÃO regride a versão quando o existente está à frente do relógio', async () => {
    const FUTURE = Date.now() + 100_000;
    const { db, records } = seedGalleryDb();
    records.set('storeSettings/public', { catalogVersion: FUTURE });
    records.set('storeProducts/s1', { name: 'Produto', price: 10, status: 'active', active: true });
    const executor = new AiToolsExecutor({ db });
    await executor.executeToggleStoreProductStatus({ productId: 's1', status: 'paused', confirmed: true }, EDIT_SCOPE);
    expect(records.get('storeSettings/public').catalogVersion).toBe(FUTURE + 1);
  });

  it('update sem imagem NÃO regride a versão e bumps consecutivos geram tokens distintos crescentes', async () => {
    const FUTURE = Date.now() + 100_000;
    const { db, records } = seedGalleryDb();
    records.set('storeSettings/public', { catalogVersion: FUTURE });
    records.set('storeProducts/s1', { name: 'Produto', price: 10, status: 'active', active: true });
    const executor = new AiToolsExecutor({ db });
    await executor.executeUpdateStoreProduct({ productId: 's1', name: 'Renomeado', confirmed: true }, EDIT_SCOPE);
    const first = records.get('storeSettings/public').catalogVersion;
    expect(first).toBe(FUTURE + 1);
    await executor.executeUpdateStoreProduct({ productId: 's1', name: 'Renomeado 2', confirmed: true }, EDIT_SCOPE);
    const second = records.get('storeSettings/public').catalogVersion;
    expect(second).toBe(FUTURE + 2);
    expect(second).toBeGreaterThan(first);
  });

  it('create NÃO regride a versão quando o existente está à frente do relógio', async () => {
    const FUTURE = Date.now() + 100_000;
    const { db, records } = seedGalleryDb();
    records.set('storeSettings/public', { catalogVersion: FUTURE });
    const executor = new AiToolsExecutor({ db });
    await executor.executeCreateStoreProduct({
      name: 'Novo', price: 10, idempotencyKey: 'nucleo-a-bump-create-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(records.get('storeSettings/public').catalogVersion).toBe(FUTURE + 1);
  });
});

describe('Núcleo A — item 7: create_store_product nasce como o front e valida objeto gerenciado', () => {
  const ASSET_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const MANAGED_PATH = `store/products/store_product_new-prod-1_asset-${ASSET_ID}.webp`;
  const MANAGED_URL = `https://cdn.luisices.com.br/${MANAGED_PATH}`;
  const BUCKET = 'papelaria-dashboard.firebasestorage.app';

  function makeStorage(metadataByPath: Map<string, any>) {
    return {
      bucket: () => ({
        name: BUCKET,
        file: (path: string) => ({
          getMetadata: async () => {
            if (!metadataByPath.has(path)) {
              throw Object.assign(new Error('object not found'), { code: 404 });
            }
            return [metadataByPath.get(path)];
          },
        }),
      }),
    };
  }

  it('URL gerenciada do próprio produto SEM objeto no Storage → rejeita invalid-argument e não grava', async () => {
    const { db, records } = seedGalleryDb();
    const executor = new AiToolsExecutor({ db, storage: makeStorage(new Map()), storageBucketName: BUCKET });
    await expect(executor.executeCreateStoreProduct({
      name: 'Sem objeto', price: 10, imageUrl: MANAGED_URL,
      idempotencyKey: 'nucleo-a-create-noobj-1', confirmed: true,
    }, EDIT_SCOPE)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(records.has('storeProducts/new-prod-1')).toBe(false);
  });

  it('URL gerenciada com metadata de OUTRO produto → rejeita invalid-argument e não grava', async () => {
    const { db, records } = seedGalleryDb();
    const storage = makeStorage(new Map([[MANAGED_PATH, {
      contentType: 'image/webp',
      metadata: { productId: 'outro-produto', assetId: ASSET_ID, userId: 'u' },
    }]]));
    const executor = new AiToolsExecutor({ db, storage, storageBucketName: BUCKET });
    await expect(executor.executeCreateStoreProduct({
      name: 'Metadata alheia', price: 10, imageUrl: MANAGED_URL,
      idempotencyKey: 'nucleo-a-create-wrongmeta-1', confirmed: true,
    }, EDIT_SCOPE)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(records.has('storeProducts/new-prod-1')).toBe(false);
  });

  it('URL gerenciada com objeto válido → nasce SÓ com imageUrl (sem images/galleryRevision)', async () => {
    const { db, records } = seedGalleryDb();
    const storage = makeStorage(new Map([[MANAGED_PATH, {
      contentType: 'image/webp',
      metadata: { productId: 'new-prod-1', assetId: ASSET_ID, userId: 'u' },
    }]]));
    const executor = new AiToolsExecutor({ db, storage, storageBucketName: BUCKET });
    const result = await executor.executeCreateStoreProduct({
      name: 'Com objeto', price: 10, imageUrl: MANAGED_URL,
      idempotencyKey: 'nucleo-a-create-ok-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 'new-prod-1' });
    const created = records.get('storeProducts/new-prod-1');
    expect(created.imageUrl).toBe(MANAGED_URL);
    expect(created).not.toHaveProperty('images');
    expect(created).not.toHaveProperty('galleryRevision');
  });

  it('URL externa → nasce SÓ com imageUrl (sem images/galleryRevision), sem validar objeto', async () => {
    const { db, records } = seedGalleryDb();
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeCreateStoreProduct({
      name: 'Externo', price: 10, imageUrl: 'https://images.example/externa.jpg',
      idempotencyKey: 'nucleo-a-create-ext-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(result).toMatchObject({ success: true, productId: 'new-prod-1' });
    const created = records.get('storeProducts/new-prod-1');
    expect(created.imageUrl).toBe('https://images.example/externa.jpg');
    expect(created).not.toHaveProperty('images');
    expect(created).not.toHaveProperty('galleryRevision');
  });
});

describe('Codex #505 — produto nascido só com imageUrl canônica: editar a capa preservando a foto COMMITA', () => {
  const ASSET_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const MANAGED_PATH = `store/products/store_product_new-prod-1_asset-${ASSET_ID}.webp`;
  const MANAGED_URL = `https://cdn.luisices.com.br/${MANAGED_PATH}`;
  const BUCKET = 'papelaria-dashboard.firebasestorage.app';

  function makeStorage(metadataByPath: Map<string, any>) {
    return {
      bucket: () => ({
        name: BUCKET,
        file: (path: string) => ({
          getMetadata: async () => {
            if (!metadataByPath.has(path)) {
              throw Object.assign(new Error('object not found'), { code: 404 });
            }
            return [metadataByPath.get(path)];
          },
        }),
      }),
    };
  }

  it('create-then-edit: a foto gerenciada original é preservada como entry canônica (antes: invalid-argument)', async () => {
    const { db, records } = seedGalleryDb();
    const storage = makeStorage(new Map([[MANAGED_PATH, {
      contentType: 'image/webp',
      metadata: { productId: 'new-prod-1', assetId: ASSET_ID, userId: 'u' },
    }]]));
    const executor = new AiToolsExecutor({ db, storage, storageBucketName: BUCKET });

    const created = await executor.executeCreateStoreProduct({
      name: 'Nascido MCP', price: 10, imageUrl: MANAGED_URL,
      idempotencyKey: 'codex505-create-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(created).toMatchObject({ success: true, productId: 'new-prod-1' });
    // Nascimento continua SÓ com imageUrl (contrato do item 7 preservado).
    const born = records.get('storeProducts/new-prod-1');
    expect(born).not.toHaveProperty('images');
    expect(born).not.toHaveProperty('galleryRevision');

    // Troca a capa por uma foto nova, preservando a gerenciada original.
    const updated = await executor.executeUpdateStoreProduct({
      productId: 'new-prod-1', imageUrl: 'https://images.example/capa-nova.jpg',
      idempotencyKey: 'codex505-update-1', confirmed: true,
    }, EDIT_SCOPE);
    expect(updated).toMatchObject({ success: true, productId: 'new-prod-1' });

    const product = records.get('storeProducts/new-prod-1');
    expect(product.imageUrl).toBe('https://images.example/capa-nova.jpg');
    expect(product.galleryRevision).toBe(1);
    expect(product.images.map((image: any) => image.url)).toEqual([
      'https://images.example/capa-nova.jpg',
      MANAGED_URL,
    ]);
    // A foto original NÃO virou legacy-<hash>: a normalização recuperou a
    // identidade canônica (assetId + storagePath do caminho da URL).
    const preserved = product.images[1];
    expect(preserved.id).toBe(ASSET_ID);
    expect(preserved.storagePath).toBe(MANAGED_PATH);
  });
});
