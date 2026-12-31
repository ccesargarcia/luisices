import { describe, expect, it, vi } from 'vitest';

const gsc = require('../../functions/orders/gscSitemapSubmission');

function createFakeDb({ settings = { storePublished: true }, products = [] } = {}) {
  const events = new Map<string, Record<string, unknown>>();
  const productData = new Map<string, Record<string, unknown>>(
    products.map((product: Record<string, unknown>) => [String(product.id), product]),
  );
  const settingsRef = {
    async get() { return { exists: Boolean(settings), data: () => settings }; },
  };
  const eventSnapshot = (id: string) => ({
    id,
    ref: { id },
    data: () => events.get(id),
  });
  const eventsCollection = {
    doc(id: string) {
      return { async set(data: Record<string, unknown>) { events.set(id, data); } };
    },
    orderBy(_field: string, direction = 'asc') {
      return {
        limit(count: number) {
          return { async get() {
            const docs = [...events.entries()]
              .sort((a, b) => Number(a[1].pendingSince) - Number(b[1].pendingSince))
              .map(([id]) => eventSnapshot(id));
            if (direction === 'desc') docs.reverse();
            return { empty: docs.length === 0, docs: docs.slice(0, count) };
          } };
        },
      };
    },
    where(_field: string, _operator: string, cutoff: number) {
      return {
        orderBy(_sortField: string, direction = 'asc') {
          return { async get() {
            const docs = [...events.entries()]
              .filter(([, data]) => Number(data.pendingSince) <= cutoff)
              .sort((a, b) => Number(a[1].pendingSince) - Number(b[1].pendingSince))
              .map(([id]) => eventSnapshot(id));
            if (direction === 'desc') docs.reverse();
            return { empty: docs.length === 0, docs };
          } };
        },
      };
    },
  };
  return {
    events,
    doc(path: string) {
      if (path === 'storeSettings/public') return settingsRef;
      const id = path.split('/').at(-1) || '';
      return { id, path };
    },
    collection(path: string) {
      if (path === 'internalJobs/gscSitemapSubmission/events') return eventsCollection;
      if (path !== 'storeProducts') throw new Error(`Coleção não prevista: ${path}`);
      return {
        doc(id: string) { return { id, path: `storeProducts/${id}` }; },
        async get() {
          const docs = [...productData.entries()].map(([id, data]) => ({
            id,
            data: () => data,
          }));
          return { docs };
        },
      };
    },
    async getAll(...refs: Array<{ id: string }>) {
      return refs.map((ref) => ({
        id: ref.id,
        exists: productData.has(ref.id),
        data: () => productData.get(ref.id),
      }));
    },
    batch() {
      const deleteIds: string[] = [];
      return {
        delete(ref: { id: string }) { deleteIds.push(ref.id); },
        async commit() { deleteIds.forEach((id) => events.delete(id)); },
      };
    },
  };
}

function sitemapResponse(urls: string[], status = 200) {
  return new Response(`<urlset>${urls.map(url => `<url><loc>${url}</loc></url>`).join('')}</urlset>`, { status });
}

describe('submissão do sitemap ao Search Console', () => {
  it('monta a URL do produto no mesmo padrão canônico da loja', () => {
    expect(gsc.buildProductSitemapUrl('prod-1', 'Caneca branca')).toBe(
      'https://luisices.com.br/loja/caneca-branca--prod-1',
    );
    expect(gsc.buildProductSitemapUrl('abc', 'Café & Açúcar')).toBe(
      'https://luisices.com.br/loja/cafe-acucar--abc',
    );
    expect(gsc.buildProductSitemapUrl('abc', '')).toBe('https://luisices.com.br/loja/abc');
    expect(gsc.buildProductSitemapUrl('abc', 'A'.repeat(80))).toBe(
      `https://luisices.com.br/loja/${'a'.repeat(60)}--abc`,
    );
  });

  it('considera apenas produtos ativos e elegíveis ao catálogo público', () => {
    expect(gsc.getPublicProductSitemapUrl('active', { name: 'Ativo', price: 10 })).toContain('/loja/ativo--active');
    expect(gsc.getPublicProductSitemapUrl('paused', { name: 'Pausado', price: 10, status: 'paused' })).toBeNull();
    expect(gsc.getPublicProductSitemapUrl('hidden', { name: 'Oculto', price: 10, active: false })).toBeNull();
    expect(gsc.getPublicProductSitemapUrl('invalid', { name: 'Sem preço', price: 0 })).toBeNull();
  });

  it('submete somente quando a URL pública muda, incluindo criação, exclusão e mudança de estado', () => {
    expect(gsc.productWriteChangesSitemap('x', null, { name: 'Novo', price: 1 })).toBe(true);
    expect(gsc.productWriteChangesSitemap('x', { name: 'Mesmo', price: 1 }, { name: 'Mesmo', price: 4 })).toBe(false);
    expect(gsc.productWriteChangesSitemap('x', { name: 'Mesmo', price: 1 }, { name: 'Mudou', price: 1 })).toBe(true);
    expect(gsc.productWriteChangesSitemap('x', { name: 'Mesmo', price: 1 }, { name: 'Mesmo', price: 1, status: 'paused' })).toBe(true);
    expect(gsc.productWriteChangesSitemap('x', { name: 'Mesmo', price: 1 }, null)).toBe(true);
  });

  it('detecta somente transição efetiva de publicação da loja', () => {
    expect(gsc.storePublicationChanged(null, { storePublished: true })).toBe(true);
    expect(gsc.storePublicationChanged({ storePublished: true }, { storePublished: false })).toBe(true);
    expect(gsc.storePublicationChanged({ storePublished: true }, { storePublished: true, catalogVersion: 2 })).toBe(false);
    expect(gsc.storePublicationChanged({ storePublished: false }, { storePublished: false, catalogVersion: 2 })).toBe(false);
  });

  it('decodifica locs XML e confere presença/remoção de URLs de produto alterados', () => {
    const xml = '<urlset><url><loc>https://luisices.com.br/loja</loc></url><url><loc>https://luisices.com.br/loja/cafe--a&amp;b</loc></url></urlset>';
    expect(gsc.parseSitemapLocations(xml)).toEqual([
      'https://luisices.com.br/loja', 'https://luisices.com.br/loja/cafe--a&b',
    ]);
  });

  it('coalesce múltiplas mudanças, aguarda o cache e submete uma única vez quando URLs atuais aparecem', async () => {
    let time = 1_000_000;
    const products = Array.from({ length: 400 }, (_, i) => ({ id: `p${i}`, name: `Produto ${i}`, price: 5 }));
    const db = createFakeDb({ products });
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    const urls = ['https://luisices.com.br/loja', ...products.map((p) => `https://luisices.com.br/loja/produto-${p.id.slice(1)}--${p.id}`)];
    const fetchImpl = vi.fn().mockImplementation(async () => sitemapResponse(urls));
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl,
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    for (const product of products) {
      await handlers.queueStoreProductChange({
        id: `event-${product.id}`,
        params: { productId: product.id },
        data: {
          before: { exists: false },
          after: { exists: true, data: () => product },
        },
      });
    }
    expect(db.events.size).toBe(400);
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(fetchImpl).toHaveBeenCalledWith('https://luisices.com.br/sitemap.xml', expect.objectContaining({
      headers: { 'Cache-Control': 'no-cache' },
    }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it('mantém o pedido enfileirado enquanto o sitemap servido estiver defasado', async () => {
    let time = 2_000_000;
    const db = createFakeDb({ products: [{ id: 'p1', name: 'Novo', price: 5 }] });
    const submit = vi.fn();
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockResolvedValue(sitemapResponse(['https://luisices.com.br/loja'])),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStoreProductChange({
      id: 'event-stale', params: { productId: 'p1' },
      data: { before: { exists: false }, after: { exists: true, data: () => ({ name: 'Novo', price: 5 }) } },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);
  });

  it('remove URL antiga após exclusão somente quando ela sumiu do sitemap servido', async () => {
    let time = 2_250_000;
    const db = createFakeDb();
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    let liveUrls = [
      'https://luisices.com.br/loja',
      'https://luisices.com.br/loja/caneca-antiga--p1',
    ];
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockImplementation(async () => sitemapResponse(liveUrls)),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStoreProductChange({
      id: 'event-delete-product',
      params: { productId: 'p1' },
      data: {
        before: { exists: true, data: () => ({ name: 'Caneca Antiga', price: 5 }) },
        after: { exists: false },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);

    liveUrls = ['https://luisices.com.br/loja'];
    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it.each([
    {
      label: 'renomeação',
      before: { name: 'Caneca Antiga', price: 5, status: 'active' },
      after: { name: 'Caneca Nova', price: 5, status: 'active' },
    },
    {
      label: 'ativação',
      before: { name: 'Caneca Nova', price: 5, status: 'paused' },
      after: { name: 'Caneca Nova', price: 5, status: 'active' },
    },
    {
      label: 'desativação',
      before: { name: 'Caneca Nova', price: 5, status: 'active' },
      after: { name: 'Caneca Nova', price: 5, status: 'paused' },
    },
  ])('enfileira e confirma no sitemap a $label de produto', async ({ before, after }) => {
    let time = 2_600_000;
    const db = createFakeDb({ products: [{ id: 'p1', ...after }] });
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    const beforeUrl = gsc.getPublicProductSitemapUrl('p1', before);
    const afterUrl = gsc.getPublicProductSitemapUrl('p1', after);
    let liveUrls = ['https://luisices.com.br/loja', ...(beforeUrl ? [beforeUrl] : [])];
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockImplementation(async () => sitemapResponse(liveUrls)),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStoreProductChange({
      id: `event-${after.status}-${after.name}`,
      params: { productId: 'p1' },
      data: {
        before: { exists: true, data: () => before },
        after: { exists: true, data: () => after },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);

    liveUrls = ['https://luisices.com.br/loja', ...(afterUrl ? [afterUrl] : [])];
    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it('ao republicar a loja, exige que o sitemap contenha todos os produtos públicos atuais', async () => {
    let time = 2_500_000;
    const product = { id: 'p1', name: 'Caneca Nova', price: 5, status: 'active' };
    const db = createFakeDb({ products: [product] });
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    let liveUrls = ['https://luisices.com.br/loja'];
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockImplementation(async () => sitemapResponse(liveUrls)),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: 'event-republish',
      data: {
        before: { exists: true, data: () => ({ storePublished: false }) },
        after: { exists: true, data: () => ({ storePublished: true }) },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);

    liveUrls = [
      'https://luisices.com.br/loja',
      'https://luisices.com.br/loja/caneca-nova--p1',
      'https://luisices.com.br/loja/produto-removido--old',
    ];
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);

    liveUrls = liveUrls.slice(0, 2);
    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it('preserva um evento novo que chega enquanto o flush envia o lote anterior', async () => {
    let time = 2_750_000;
    const settings = { storePublished: true };
    const db = createFakeDb({ settings });
    let handlers: ReturnType<typeof gsc.createGscSubmissionHandlers>;
    const submit = vi.fn().mockImplementation(async () => {
      settings.storePublished = false;
      await handlers.queueStorePublicationChange({
        id: 'event-arrives-during-submit',
        data: {
          before: { exists: true, data: () => ({ storePublished: true }) },
          after: { exists: true, data: () => ({ storePublished: false }) },
        },
      });
      return { submitted: true };
    });
    handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockResolvedValue(sitemapResponse(['https://luisices.com.br/loja'])),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: 'event-initial-publication',
      data: {
        before: { exists: true, data: () => ({ storePublished: false }) },
        after: { exists: true, data: () => ({ storePublished: true }) },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;

    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect([...db.events.values()].map((event) => event.eventId)).toEqual([
      'event-arrives-during-submit',
    ]);
  });

  it('bloqueia submissão e limpa fila quando a Search Console devolve 401', async () => {
    let time = 3_500_000;
    const db = createFakeDb();
    const submit = vi.fn().mockRejectedValue({ response: { status: 401 } });
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: vi.fn().mockResolvedValue(sitemapResponse(['https://luisices.com.br/loja'])),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: 'event-auth-401',
      data: {
        before: { exists: true, data: () => ({ storePublished: false }) },
        after: { exists: true, data: () => ({ storePublished: true }) },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it.each([
    {
      label: 'timeout de rede',
      failedResponse: () => Promise.reject(new Error('fetch timeout')),
    },
    {
      label: 'HTTP 503',
      failedResponse: () => Promise.resolve(sitemapResponse([], 503)),
    },
  ])('mantém a fila quando falha a leitura do sitemap por $label', async ({ failedResponse }) => {
    let time = 3_750_000;
    const db = createFakeDb();
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    const fetchImpl = vi.fn()
      .mockImplementationOnce(failedResponse)
      .mockResolvedValue(sitemapResponse(['https://luisices.com.br/loja']));
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl,
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: `event-sitemap-read-${time}`,
      data: {
        before: { exists: true, data: () => ({ storePublished: false }) },
        after: { exists: true, data: () => ({ storePublished: true }) },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    expect(submit).not.toHaveBeenCalled();
    expect(db.events.size).toBe(1);

    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);
  });

  it('bloqueia retry contínuo em 401/403 e tenta novamente erro transitório no próximo ciclo', async () => {
    let time = 3_000_000;
    const db = createFakeDb();
    const submit = vi.fn().mockRejectedValueOnce({ response: { status: 403 } });
    const fetchImpl = vi.fn().mockImplementation(async () => sitemapResponse(['https://luisices.com.br/loja']));
    const handlers = gsc.createGscSubmissionHandlers({
      db, submit, fetchImpl, now: () => time, projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: 'event-auth',
      data: { before: { exists: true, data: () => ({ storePublished: false }) }, after: { exists: true, data: () => ({ storePublished: true }) } },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await handlers.flushSitemapSubmission();
    await handlers.flushSitemapSubmission();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(db.events.size).toBe(0);

    const retryDb = createFakeDb();
    const retrySubmit = vi.fn().mockRejectedValueOnce({ response: { status: 503 } }).mockResolvedValue({});
    const retryHandlers = gsc.createGscSubmissionHandlers({
      db: retryDb, submit: retrySubmit, fetchImpl, now: () => time, projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await retryHandlers.queueStorePublicationChange({
      id: 'event-transient',
      data: { before: { exists: false }, after: { exists: true, data: () => ({ storePublished: true }) } },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    await retryHandlers.flushSitemapSubmission();
    expect(retryDb.events.size).toBe(1);
    await retryHandlers.flushSitemapSubmission();
    expect(retrySubmit).toHaveBeenCalledTimes(2);
    expect(retryDb.events.size).toBe(0);
  });

  it('usa a Domain Property e envia PUT sem corpo para o sitemap de produção', async () => {
    const authClient = { request: vi.fn().mockResolvedValue({ status: 204 }) };
    const result = await gsc.submitProductionSitemap({ authClient, projectId: 'papelaria-dashboard' });
    expect(result).toEqual({
      submitted: true,
      siteUrl: 'sc-domain:luisices.com.br',
      sitemapUrl: 'https://luisices.com.br/sitemap.xml',
    });
    expect(authClient.request).toHaveBeenCalledWith({
      url: 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aluisices.com.br/sitemaps/https%3A%2F%2Fluisices.com.br%2Fsitemap.xml',
      method: 'PUT',
    });
  });

  it('não faz requisição no projeto Dev/Beta e classifica 401/403 como falha permanente de autorização', async () => {
    const authClient = { request: vi.fn() };
    await expect(gsc.submitProductionSitemap({ authClient, projectId: 'luisices-dev' }))
      .resolves.toEqual({ submitted: false, reason: 'non-production-project' });
    expect(authClient.request).not.toHaveBeenCalled();
    expect(gsc.isPermanentAuthorizationError({ response: { status: 403 } })).toBe(true);
    expect(gsc.isPermanentAuthorizationError({ response: { status: 503 } })).toBe(false);
  });
});
