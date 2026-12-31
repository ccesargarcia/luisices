const { GoogleAuth } = require('google-auth-library');

const PRODUCTION_PROJECT_ID = 'papelaria-dashboard';
const GSC_SITE_URL = 'sc-domain:luisices.com.br';
const PRODUCTION_SITEMAP_URL = 'https://luisices.com.br/sitemap.xml';
const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters';
const SUBMISSION_EVENTS_PATH = 'internalJobs/gscSitemapSubmission/events';
const SITEMAP_SETTLE_DELAY_MS = 210_000;
const crypto = require('node:crypto');

function slugifyProductName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

function buildProductSitemapUrl(productId, name) {
  const id = String(productId || '').trim();
  if (!id) return null;
  const slug = slugifyProductName(name);
  const path = slug ? `${slug}--${id}` : id;
  return `https://luisices.com.br/loja/${path}`;
}

function getPublicProductSitemapUrl(productId, data) {
  if (!data || !data.name) return null;
  const status = data.status || (data.active === false ? 'hidden' : 'active');
  const rawPrice = Number(data.price ?? data.unitPrice);
  const priceCents = Math.round(rawPrice * 100);
  if (status !== 'active' || !Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isSafeInteger(priceCents)) {
    return null;
  }
  return buildProductSitemapUrl(productId, String(data.name).slice(0, 200));
}

function productWriteChangesSitemap(productId, before, after) {
  return getPublicProductSitemapUrl(productId, before)
    !== getPublicProductSitemapUrl(productId, after);
}

function storePublicationChanged(before, after) {
  return Boolean(before && before.storePublished !== false)
    !== Boolean(after && after.storePublished !== false);
}

function getEventDocumentId(eventId) {
  return crypto.createHash('sha256').update(String(eventId || '')).digest('hex');
}

function parseSitemapLocations(xml) {
  return [...String(xml || '').matchAll(/<loc>([\s\S]*?)<\/loc>/gi)]
    .map((match) => match[1].replace(/&(amp|lt|gt|quot|apos);/g, (entity) => ({
      '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
    })[entity]))
    .sort();
}

function buildSubmissionApiUrl(siteUrl = GSC_SITE_URL, sitemapUrl = PRODUCTION_SITEMAP_URL) {
  return `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(sitemapUrl)}`;
}

function getHttpStatus(error) {
  return error?.response?.status ?? error?.status ?? error?.code ?? null;
}

function isPermanentAuthorizationError(error) {
  const status = getHttpStatus(error);
  return status === 401 || status === 403 || status === 'PERMISSION_DENIED' || status === 'UNAUTHENTICATED';
}

async function submitProductionSitemap({ authClient, projectId = process.env.GCLOUD_PROJECT } = {}) {
  if (projectId !== PRODUCTION_PROJECT_ID) {
    return { submitted: false, reason: 'non-production-project' };
  }

  const client = authClient || await new GoogleAuth({ scopes: [WEBMASTERS_SCOPE] }).getClient();
  await client.request({
    url: buildSubmissionApiUrl(),
    method: 'PUT',
  });
  return { submitted: true, siteUrl: GSC_SITE_URL, sitemapUrl: PRODUCTION_SITEMAP_URL };
}

function createGscSubmissionHandlers({ db, submit = submitProductionSitemap, logger = {}, fetchImpl = fetch,
  now = Date.now, projectId = process.env.GCLOUD_PROJECT } = {}) {
  const eventsRef = db.collection(SUBMISSION_EVENTS_PATH);

  const enqueue = async (event, data) => {
    if (projectId !== PRODUCTION_PROJECT_ID) return;
    await eventsRef.doc(getEventDocumentId(event.id)).set({
      ...data,
      eventId: event.id,
      pendingSince: now(),
    });
  };

  const queueStoreProductChange = async (event) => {
    if (projectId !== PRODUCTION_PROJECT_ID) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    const productId = event.params?.productId;
    if (!productWriteChangesSitemap(productId, before, after)) return;
    await enqueue(event, {
      kind: 'product',
      productId,
      previousUrl: getPublicProductSitemapUrl(productId, before),
      nextUrl: getPublicProductSitemapUrl(productId, after),
    });
  };

  const queueStorePublicationChange = async (event) => {
    if (projectId !== PRODUCTION_PROJECT_ID) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!storePublicationChanged(before, after)) return;
    await enqueue(event, {
      kind: 'store-publication',
      storePublished: Boolean(after && after.storePublished !== false),
    });
  };

  const flushSitemapSubmission = async () => {
    if (projectId !== PRODUCTION_PROJECT_ID) return;
    const latestSnap = await eventsRef.orderBy('pendingSince', 'desc').limit(1).get();
    if (latestSnap.empty) return;
    const latest = latestSnap.docs[0].data() || {};
    if (!Number.isFinite(latest.pendingSince) || now() - latest.pendingSince < SITEMAP_SETTLE_DELAY_MS) return;
    const cutoff = now() - SITEMAP_SETTLE_DELAY_MS;
    const pendingSnap = await eventsRef.where('pendingSince', '<=', cutoff).orderBy('pendingSince', 'asc').get();
    if (pendingSnap.empty) return;
    const pending = pendingSnap.docs.map((doc) => ({ ref: doc.ref, data: doc.data() || {} }));
    const token = `${pending.length}-queued-events`;

    const settingsSnap = await db.doc('storeSettings/public').get();
    const settings = settingsSnap.exists ? settingsSnap.data() || {} : null;
    const currentStorePublished = Boolean(settings && settings.storePublished !== false);
    const storeWasRepublished = pending.some((item) =>
      item.data.kind === 'store-publication' && item.data.storePublished === true,
    );
    const productIds = [...new Set(pending
      .filter((item) => item.data.kind === 'product' && item.data.productId)
      .map((item) => item.data.productId))];
    const [productSnaps, fullCatalogSnap] = await Promise.all([
      productIds.length ? db.getAll(...productIds.map((id) => db.doc(`storeProducts/${id}`))) : [],
      storeWasRepublished && currentStorePublished ? db.collection('storeProducts').get() : null,
    ]);
    const currentProducts = new Map(productSnaps.map((snap) => [snap.id, snap.exists ? snap.data() || {} : null]));
    const expectedChangedUrls = new Set();
    const obsoleteUrls = new Set();
    if (fullCatalogSnap) {
      for (const productSnap of fullCatalogSnap.docs) {
        const url = getPublicProductSitemapUrl(productSnap.id, productSnap.data() || {});
        if (url) expectedChangedUrls.add(url);
      }
    }
    for (const item of pending) {
      const change = item.data;
      if (change.kind !== 'product') continue;
      const currentUrl = currentStorePublished
        ? getPublicProductSitemapUrl(change.productId, currentProducts.get(change.productId))
        : null;
      if (currentUrl) expectedChangedUrls.add(currentUrl);
      for (const url of [change.previousUrl, change.nextUrl]) {
        if (url && url !== currentUrl) obsoleteUrls.add(url);
      }
    }

    try {
      const sitemapResponse = await fetchImpl(PRODUCTION_SITEMAP_URL, {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' },
      });
      const liveUrls = sitemapResponse.ok ? parseSitemapLocations(await sitemapResponse.text()) : [];
      const liveSet = new Set(liveUrls);
      const publicationWasRemoved = !currentStorePublished;
      const liveProductUrls = liveUrls
        .filter((url) => url.startsWith('https://luisices.com.br/loja/'))
        .sort();
      const productUrlsMatch = fullCatalogSnap
        ? JSON.stringify(liveProductUrls) === JSON.stringify([...expectedChangedUrls].sort())
        : [...expectedChangedUrls].every((url) => liveSet.has(url))
          && [...obsoleteUrls].every((url) => !liveSet.has(url));
      const publicationUrlsMatch = !publicationWasRemoved
        || (liveUrls.length === 1 && liveUrls[0] === 'https://luisices.com.br/loja');
      if (!sitemapResponse.ok || !liveSet.has('https://luisices.com.br/loja') || !productUrlsMatch || !publicationUrlsMatch) {
        logger.warn('Production sitemap has not caught up with the latest catalog; submission remains queued.', {
          eventToken: token,
          changedProducts: productIds.length,
          status: sitemapResponse.status,
        });
        return;
      }
      await submit({ projectId });
      await deletePendingEvents(db, pending);
      logger.info('Fresh production sitemap submitted to Google Search Console.', {
        eventToken: token,
        changedProducts: productIds.length,
      });
    } catch (error) {
      if (isPermanentAuthorizationError(error)) {
        await deletePendingEvents(db, pending);
        logger.error('Search Console runtime identity lacks sitemap submission permission.', {
          eventToken: token,
          status: getHttpStatus(error),
        });
        return;
      }
      logger.warn('Search Console sitemap submission will be retried on the next scheduled run.', {
        eventToken: token,
        status: getHttpStatus(error),
        message: error?.message,
      });
    }
  };

  return { queueStoreProductChange, queueStorePublicationChange, flushSitemapSubmission };
}

async function deletePendingEvents(db, pending) {
  for (let index = 0; index < pending.length; index += 500) {
    const batch = db.batch();
    pending.slice(index, index + 500).forEach((item) => batch.delete(item.ref));
    await batch.commit();
  }
}

function createProductionGscTriggers() {
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { logger } = require('firebase-functions');
  const { getFirestore } = require('firebase-admin/firestore');
  const handlers = createGscSubmissionHandlers({ db: getFirestore(), logger });

  const queueStoreProductChange = onDocumentWritten({
    document: 'storeProducts/{productId}',
    region: 'us-central1',
    retry: true,
  }, handlers.queueStoreProductChange);
  const queueStorePublicationChange = onDocumentWritten({
    document: 'storeSettings/public',
    region: 'us-central1',
    retry: true,
  }, handlers.queueStorePublicationChange);
  const flushSitemapSubmission = onSchedule(
    {
      schedule: 'every 1 minutes',
      timeZone: 'America/Sao_Paulo',
      region: 'us-central1',
      concurrency: 1,
      maxInstances: 1,
      retryCount: 0,
    },
    handlers.flushSitemapSubmission,
  );
  return { queueStoreProductChange, queueStorePublicationChange, flushSitemapSubmission };
}

module.exports = {
  PRODUCTION_PROJECT_ID,
  GSC_SITE_URL,
  PRODUCTION_SITEMAP_URL,
  WEBMASTERS_SCOPE,
  buildProductSitemapUrl,
  getPublicProductSitemapUrl,
  productWriteChangesSitemap,
  storePublicationChanged,
  parseSitemapLocations,
  getEventDocumentId,
  buildSubmissionApiUrl,
  getHttpStatus,
  isPermanentAuthorizationError,
  submitProductionSitemap,
  createGscSubmissionHandlers,
  createProductionGscTriggers,
  SUBMISSION_EVENTS_PATH,
  SITEMAP_SETTLE_DELAY_MS,
};
