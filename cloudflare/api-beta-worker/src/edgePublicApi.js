/**
 * Handlers Edge-native (Cloudflare Workers) para Fase 1:
 * - GET|HEAD /api/health (zero dependências)
 * - GET|HEAD /api/public-catalog-products (Firestore REST + Edge Cache)
 * - GET|HEAD /api/public-order-tracking (Firestore REST + Edge Cache curto)
 *
 * Quando `FIREBASE_SERVICE_ACCOUNT_JSON` (ou `GOOGLE_SERVICE_ACCOUNT_JSON`) não está
 * configurado no Worker, os endpoints Firestore retornam `null` para manter fallback
 * transparente ao upstream Vercel/GCP.
 */

const TOKEN_AUDIENCE = 'https://oauth2.googleapis.com/token';
const DATASTORE_AND_STORAGE_SCOPES = [
  'https://www.googleapis.com/auth/datastore',
  'https://www.googleapis.com/auth/devstorage.read_only',
  'https://www.googleapis.com/auth/identitytoolkit',
].join(' ');
const FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const PROFILE_CACHE_TTL_MS = 15_000;
const PUBLIC_STORE_SETTING_FIELDS = new Set([
  'businessName', 'businessPhone', 'businessTagline', 'featureFlags', 'instagramColabUrl',
  'instagramUrl', 'name', 'storePublished', 'storeUnpublishMessage', 'tagline', 'websiteUrl',
  'whatsappPhone', 'catalogAboutBadge', 'catalogAboutImageUrl', 'catalogAboutPillar1Text',
  'catalogAboutPillar1Title', 'catalogAboutPillar2Text', 'catalogAboutPillar2Title',
  'catalogAboutPillar3Text', 'catalogAboutPillar3Title', 'catalogAboutPillars', 'catalogAboutText',
  'catalogAboutTitle', 'catalogAdvanceNoticeText', 'catalogAnnouncement', 'catalogBackgroundStyle',
  'catalogBadge', 'catalogBanner', 'catalogBannerAutoPlay', 'catalogBannerFixed',
  'catalogBannerInterval', 'catalogBanners', 'catalogButtonRadius', 'catalogButtonStyle',
  'catalogCardDensity', 'catalogCategoryFilterStyle', 'catalogCustomSections', 'catalogDefaultSort',
  'catalogFaq1A', 'catalogFaq1Q', 'catalogFaq2A', 'catalogFaq2Q', 'catalogFaq3A', 'catalogFaq3Q',
  'catalogFaq4A', 'catalogFaq4Q', 'catalogFaq5A', 'catalogFaq5Q', 'catalogFaqBadge',
  'catalogFaqItems', 'catalogFaqTitle', 'catalogFeature1Text', 'catalogFeature1Title',
  'catalogFeature2Text', 'catalogFeature2Title', 'catalogFeature3Text', 'catalogFeature3Title',
  'catalogFeature4Text', 'catalogFeature4Title', 'catalogFeatureItems', 'catalogFeaturesBadge',
  'catalogFeaturesTitle', 'catalogFloatingWhatsAppText', 'catalogFooterBusinessHours',
  'catalogFooterCopyright', 'catalogFooterLocation', 'catalogFooterNotice', 'catalogFooterText',
  'catalogHeaderBackground', 'catalogHeaderBgColor', 'catalogHeaderHeight', 'catalogHeaderHideText',
  'catalogHeaderLogoPosition', 'catalogHeaderTextColor', 'catalogHeroDescription', 'catalogHeroTitle',
  'catalogHowItWorksBadge', 'catalogHowItWorksStep1Text', 'catalogHowItWorksStep1Title',
  'catalogHowItWorksStep2Text', 'catalogHowItWorksStep2Title', 'catalogHowItWorksStep3Text',
  'catalogHowItWorksStep3Title', 'catalogHowItWorksStep4Text', 'catalogHowItWorksStep4Title',
  'catalogHowItWorksSteps', 'catalogHowItWorksSubtitle', 'catalogHowItWorksTitle',
  'catalogImageAspect', 'catalogLogo', 'catalogMinOrderAmount', 'catalogPixDiscountText',
  'catalogPrimaryColor', 'catalogProductsPerPage', 'catalogShowAbout', 'catalogShowBadgeBestSeller',
  'catalogShowBadgeCustomizable', 'catalogShowBadgeLeadTime', 'catalogShowBadgeNew', 'catalogShowFaq',
  'catalogShowFeatures', 'catalogShowFloatingWhatsApp', 'catalogShowHero', 'catalogShowHowItWorks',
  'catalogStatusText', 'catalogStoreMode', 'catalogStoreName', 'catalogStoreTagline',
  'catalogTypographyStyle', 'catalogWhatsappCustomizationLabel', 'catalogWhatsappFooter',
  'catalogWhatsappGreeting', 'catalogWhatsappPhone',
]);

let cachedOAuthToken = {
  clientEmail: '',
  accessToken: '',
  expiresAtMs: 0,
};
let cachedJwks = {
  keys: null,
  expiresAtMs: 0,
};
const cachedProfiles = new Map();

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj) {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem) {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function parseServiceAccount(env) {
  const raw = env?.FIREBASE_SERVICE_ACCOUNT_JSON || env?.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (
      parsed
      && typeof parsed.client_email === 'string'
      && typeof parsed.private_key === 'string'
    ) {
      return {
        projectId: typeof env?.FIREBASE_PROJECT_ID === 'string' && env.FIREBASE_PROJECT_ID.trim()
          ? env.FIREBASE_PROJECT_ID.trim()
          : parsed.project_id,
        clientEmail: parsed.client_email,
        privateKey: parsed.private_key,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function getGoogleAccessToken(serviceAccount) {
  const nowMs = Date.now();
  if (
    cachedOAuthToken.accessToken
    && cachedOAuthToken.clientEmail === serviceAccount.clientEmail
    && cachedOAuthToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > nowMs
  ) {
    return cachedOAuthToken.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = base64UrlEncodeJson({
    iss: serviceAccount.clientEmail,
    scope: DATASTORE_AND_STORAGE_SCOPES,
    aud: TOKEN_AUDIENCE,
    iat,
    exp,
  });
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(serviceAccount.privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );
  const jwt = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;

  const response = await fetch(TOKEN_AUDIENCE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`,
  });

  if (!response.ok) {
    throw new Error(`Google OAuth token exchange failed (${response.status})`);
  }
  const payload = await response.json();
  if (!payload?.access_token) {
    throw new Error('Google OAuth token response missing access_token');
  }

  const expiresInSec = Number.isFinite(Number(payload.expires_in)) ? Number(payload.expires_in) : 3600;
  cachedOAuthToken = {
    clientEmail: serviceAccount.clientEmail,
    accessToken: payload.access_token,
    expiresAtMs: nowMs + expiresInSec * 1000,
  };
  return payload.access_token;
}

export function decodeFirestoreValue(value) {
  if (!value || typeof value !== 'object') return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('nullValue' in value) return null;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const values = Array.isArray(value.arrayValue?.values) ? value.arrayValue.values : [];
    return values.map(decodeFirestoreValue);
  }
  if ('mapValue' in value) {
    return decodeFirestoreFields(value.mapValue?.fields);
  }
  return undefined;
}

export function decodeFirestoreFields(fields) {
  const result = {};
  if (!fields || typeof fields !== 'object') return result;
  for (const [key, val] of Object.entries(fields)) {
    result[key] = decodeFirestoreValue(val);
  }
  return result;
}

function docIdFromName(name) {
  if (typeof name !== 'string') return '';
  const parts = name.split('/');
  return parts[parts.length - 1] || '';
}

function selectPublicStorefrontSettings(settings) {
  const storefrontSettings = {};
  for (const field of PUBLIC_STORE_SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(settings || {}, field)) {
      storefrontSettings[field] = settings[field];
    }
  }
  return storefrontSettings;
}

export async function firestoreGetDoc(projectId, accessToken, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (response.status === 404) {
    return { exists: false, data: null };
  }
  if (!response.ok) {
    throw new Error(`Firestore GET ${docPath} failed (${response.status})`);
  }
  const doc = await response.json();
  return {
    exists: true,
    id: docIdFromName(doc.name),
    data: decodeFirestoreFields(doc.fields),
    updateTime: doc.updateTime || null,
  };
}

export async function firestoreRunQuery(projectId, accessToken, structuredQuery) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!response.ok) {
    throw new Error(`Firestore runQuery failed (${response.status})`);
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && row.document)
    .map((row) => ({
      id: docIdFromName(row.document.name),
      data: decodeFirestoreFields(row.document.fields),
    }));
}

function getEdgeCache() {
  return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
}

function buildCacheableResponse(response) {
  const headers = new Headers(response.headers);
  headers.delete('Vary');
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Methods');
  headers.delete('Access-Control-Allow-Headers');
  headers.delete('Access-Control-Expose-Headers');
  headers.delete('Access-Control-Max-Age');
  headers.delete('X-Edge-Cache');
  return new Response(response.clone().body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function applyCacheHitResponse(request, hit, corsHeaders) {
  const headers = new Headers(hit.headers);
  headers.delete('Vary');
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Methods');
  headers.delete('Access-Control-Allow-Headers');
  headers.delete('Access-Control-Expose-Headers');
  headers.delete('Access-Control-Max-Age');
  for (const [k, v] of Object.entries(corsHeaders)) headers.set(k, v);
  headers.set('X-Edge-Cache', 'HIT');
  headers.set('X-Edge-Handler', 'cloudflare-worker');
  if (request.method === 'HEAD') {
    void hit.body?.cancel?.();
    return new Response(null, { status: hit.status, headers });
  }
  return new Response(hit.body, { status: hit.status, headers });
}

export function jsonEdgeResponse(request, bodyObj, status, headersObj) {
  const headers = {
    ...headersObj,
    'Content-Type': 'application/json; charset=utf-8',
    'X-Edge-Handler': 'cloudflare-worker',
  };
  return new Response(
    request.method === 'HEAD' ? null : JSON.stringify(bodyObj),
    { status, headers },
  );
}

async function handleEdgeHealth(request, env, corsHeaders) {
  return jsonEdgeResponse(
    request,
    {
      ok: true,
      runtime: 'cloudflare-workers',
      environment: env?.ENVIRONMENT || 'unknown',
      region: request.cf?.colo || 'edge',
      timestamp: new Date().toISOString(),
    },
    200,
    {
      ...corsHeaders,
      'Cache-Control': 'no-store',
    },
  );
}

function legacyGalleryId(url) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `legacy-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function normalizePublicGallery(data) {
  const rawImages = Array.isArray(data.images) ? data.images : [];
  const hasCanonicalObjects = rawImages.some((image) => image && typeof image === 'object' && !Array.isArray(image));
  const hasCanonicalGallery = hasCanonicalObjects || (
    Array.isArray(data.images) && Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0
  );
  const imageUrl = typeof data.imageUrl === 'string' ? data.imageUrl.trim() : '';
  const photoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.trim() : '';
  const candidates = hasCanonicalGallery ? rawImages : [imageUrl, photoUrl, ...rawImages];
  const images = [];
  const seenIds = new Set();
  const seenUrls = new Set();
  for (const value of candidates) {
    const candidate = typeof value === 'string'
      ? { id: legacyGalleryId(value), url: value }
      : value && typeof value === 'object' && !Array.isArray(value)
        ? { id: value.id, url: value.url }
        : null;
    if (!candidate) continue;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const url = typeof candidate.url === 'string' ? candidate.url.trim() : '';
    if (!id || id.length > 128 || !url || url.length > 2048) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    } catch { continue; }
    if (seenIds.has(id) || seenUrls.has(url)) continue;
    seenIds.add(id);
    seenUrls.add(url);
    images.push({ id, url });
    if (images.length === 6) break;
  }
  return images;
}

function safePublicCatalogUrl(value) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!url || url.length > 2048) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? url : '';
  } catch { return ''; }
}

function normalizeCatalogProducts(docs) {
  const products = [];
  for (const doc of docs) {
    const data = doc.data || {};
    const status = data.status || (data.active === false ? 'hidden' : 'active');
    const rawPrice = Number(data.price ?? data.unitPrice);
    const priceCents = Math.round(rawPrice * 100);
    if (
      !data.name
      || !Number.isFinite(rawPrice)
      || rawPrice <= 0
      || !Number.isSafeInteger(priceCents)
      || !['active', 'paused'].includes(status)
    ) {
      continue;
    }
    const rawLead = data.leadTimeDays;
    const leadTimeDays = rawLead !== undefined && rawLead !== null && Number.isFinite(Number(rawLead))
      ? Math.max(0, Number(rawLead))
      : 5;
    const images = normalizePublicGallery(data);
    const hasCanonicalGallery = Array.isArray(data.images) && Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0;
    const imageUrl = images[0]?.url || (hasCanonicalGallery ? '' : safePublicCatalogUrl(data.imageUrl) || safePublicCatalogUrl(data.photoUrl));
    const item = {
      id: doc.id,
      name: String(data.name).slice(0, 200),
      price: priceCents / 100,
      category: typeof data.category === 'string' ? data.category.slice(0, 100) : 'Geral',
      description: typeof data.description === 'string' ? data.description.slice(0, 4000) : '',
      imageUrl,
      images,
      leadTimeDays,
      isCustomizable: data.isCustomizable !== false,
      status,
    };
    if (typeof data.badge === 'string') item.badge = data.badge.slice(0, 80);
    if (Number.isFinite(Number(data.order))) item.order = Number(data.order);
    if (typeof data.createdAt === 'string') item.createdAt = data.createdAt;
    products.push(item);
  }
  return products;
}

function resolveCatalogVersionToken(settings) {
  const raw = settings?.data?.catalogVersion;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const asNumber = Number(raw);
    return Number.isFinite(asNumber) ? asNumber : raw.trim();
  }
  if (typeof settings?.updateTime === 'string' && settings.updateTime.trim().length > 0) {
    return settings.updateTime.trim();
  }
  return null;
}

async function handleEdgePublicCatalogProducts(request, env, ctx, corsHeaders) {
  const serviceAccount = parseServiceAccount(env);
  if (!serviceAccount?.projectId) return null;

  const url = new URL(request.url);
  const cache = getEdgeCache();
  let accessToken = null;
  let settings = null;
  let catalogVersion = null;
  let cacheKeyUrl = `https://${url.hostname}/api/public-catalog-products`;

  try {
    accessToken = await getGoogleAccessToken(serviceAccount);
    settings = await firestoreGetDoc(serviceAccount.projectId, accessToken, 'storeSettings/public');
    catalogVersion = resolveCatalogVersionToken(settings);
    if (catalogVersion !== null) {
      cacheKeyUrl = `${cacheKeyUrl}?v=${encodeURIComponent(String(catalogVersion))}`;
    }
  } catch {
    // Degradação segura: falha ao ler settings/versão nunca vira erro de catálogo.
    // Usa a chave fixa atual no Cache API; em MISS, tenta novamente ou cai para upstream.
    settings = null;
    catalogVersion = null;
  }

  const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        return applyCacheHitResponse(request, hit, corsHeaders);
      }
    } catch {
      // Silencioso: segue para Firestore REST
    }
  }

  if (!accessToken) {
    accessToken = await getGoogleAccessToken(serviceAccount);
  }
  if (!settings) {
    settings = await firestoreGetDoc(serviceAccount.projectId, accessToken, 'storeSettings/public');
    catalogVersion = resolveCatalogVersionToken(settings);
  }

  let bodyPayload = {
    products: [],
    storefrontSettings: selectPublicStorefrontSettings(settings.data),
    catalogVersion,
  };
  if (settings.exists && settings.data?.storePublished !== false) {
    const productDocs = await firestoreRunQuery(serviceAccount.projectId, accessToken, {
      from: [{ collectionId: 'storeProducts' }],
      select: {
        fields: [
          'name', 'price', 'unitPrice', 'category', 'description',
          'imageUrl', 'photoUrl', 'images', 'galleryRevision', 'leadTimeDays', 'badge',
          'isCustomizable', 'active', 'status', 'order', 'createdAt',
        ].map((fieldPath) => ({ fieldPath })),
      },
    });
    bodyPayload = {
      products: normalizeCatalogProducts(productDocs),
      storefrontSettings: selectPublicStorefrontSettings(settings.data),
      catalogVersion,
    };
  }

  const response = jsonEdgeResponse(request, bodyPayload, 200, {
    ...corsHeaders,
    'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
    'X-Edge-Cache': 'MISS',
  });
  if (cache && request.method === 'GET') {
    const putPromise = cache.put(cacheKey, buildCacheableResponse(response)).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(putPromise);
  }
  return response;
}

function buildTrackingTemplate(settings, ownerUid) {
  const raw = settings.orderTrackingTemplate && typeof settings.orderTrackingTemplate === 'object'
    ? settings.orderTrackingTemplate
    : {};
  const safeText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const safeColor = (value) => (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '');
  const logoUrl = safeText(raw.logoUrl, 500);

  const isOwnedTrackingLogo = (value) => {
    try {
      const parsed = new URL(value);
      let storagePath = '';
      if (['cdn.luisices.com.br', 'cdn-dev.luisices.com.br'].includes(parsed.hostname)) {
        storagePath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
      } else if (parsed.hostname === 'firebasestorage.googleapis.com') {
        const match = parsed.pathname.match(/\/o\/(.+)$/);
        if (match) storagePath = decodeURIComponent(match[1]);
      }
      return storagePath.startsWith(`users/${ownerUid}/tracking-logo/`)
        && storagePath.split('/').length === 4
        && !storagePath.split('/').includes('..');
    } catch {
      return false;
    }
  };

  return {
    layout: ['classic', 'editorial', 'soft'].includes(raw.layout) ? raw.layout : 'classic',
    brandName: safeText(raw.brandName, 80) || safeText(settings.businessName, 80),
    logoUrl: isOwnedTrackingLogo(logoUrl)
      ? logoUrl
      : (typeof settings.logo === 'string' && /^https:\/\//i.test(settings.logo) ? settings.logo.slice(0, 500) : ''),
    title: safeText(raw.title, 100) || 'Acompanhe seu pedido',
    subtitle: safeText(raw.subtitle, 160) || 'Veja as atualizações do seu pedido por aqui.',
    footerText: safeText(raw.footerText, 240) || 'Dúvidas? Fale com a nossa equipe.',
    backgroundColor: safeColor(raw.backgroundColor),
    surfaceColor: safeColor(raw.surfaceColor),
    primaryColor: safeColor(raw.primaryColor),
    textColor: safeColor(raw.textColor),
    showLogo: typeof raw.showLogo === 'boolean' ? raw.showLogo : true,
    showProgress: typeof raw.showProgress === 'boolean' ? raw.showProgress : true,
    showProduct: typeof raw.showProduct === 'boolean' ? raw.showProduct : true,
    showQuantity: typeof raw.showQuantity === 'boolean' ? raw.showQuantity : true,
    showDeliveryDate: typeof raw.showDeliveryDate === 'boolean' ? raw.showDeliveryDate : true,
    showTrackingCode: typeof raw.showTrackingCode === 'boolean' ? raw.showTrackingCode : true,
    productLabel: safeText(raw.productLabel, 40) || 'Item',
    quantityLabel: safeText(raw.quantityLabel, 40) || 'Quantidade',
    deliveryLabel: safeText(raw.deliveryLabel, 40) || 'Previsão de entrega',
    trackingLabel: safeText(raw.trackingLabel, 40) || 'Código de rastreio',
    whatsapp: safeText(settings.catalogWhatsappPhone, 30),
    showFloatingWhatsApp: typeof settings.catalogShowFloatingWhatsApp === 'boolean'
      ? settings.catalogShowFloatingWhatsApp
      : true,
    floatingWhatsAppText: safeText(settings.catalogFloatingWhatsAppText, 80) || 'Fale Conosco no WhatsApp',
  };
}

async function handleEdgePublicOrderTracking(request, env, ctx, corsHeaders) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
    return jsonEdgeResponse(
      request,
      { error: { code: 'not-found', message: 'Link de acompanhamento inválido ou desativado.' } },
      404,
      { ...corsHeaders, 'Cache-Control': 'no-store' },
    );
  }

  const serviceAccount = parseServiceAccount(env);
  if (!serviceAccount?.projectId) return null;

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');

  const cache = getEdgeCache();
  const cacheKey = new Request(`https://${url.hostname}/api/public-order-tracking?hash=${tokenHash}`, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        return applyCacheHitResponse(request, hit, corsHeaders);
      }
    } catch {
      // Silencioso: segue para Firestore REST
    }
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const orderDocs = await firestoreRunQuery(serviceAccount.projectId, accessToken, {
    from: [{ collectionId: 'orders' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'publicTrackingHash' },
        op: 'EQUAL',
        value: { stringValue: tokenHash },
      },
    },
    limit: 1,
  });

  if (orderDocs.length === 0) {
    return jsonEdgeResponse(
      request,
      { error: { code: 'not-found', message: 'Link de acompanhamento inválido ou desativado.' } },
      404,
      { ...corsHeaders, 'Cache-Control': 'no-store' },
    );
  }

  const order = orderDocs[0].data || {};
  const expiryIsMissing = !Object.prototype.hasOwnProperty.call(order, 'publicTrackingExpiresAt');
  const expiresAtMs = typeof order.publicTrackingExpiresAt === 'string'
    ? Date.parse(order.publicTrackingExpiresAt)
    : Number.NaN;
  const isExpired = order.publicTrackingExpiresAt !== null
    && (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now());
  if (order.publicTrackingHash !== tokenHash || order.isArchived || expiryIsMissing || isExpired) {
    return jsonEdgeResponse(
      request,
      { error: { code: 'not-found', message: 'Link de acompanhamento inválido ou desativado.' } },
      404,
      { ...corsHeaders, 'Cache-Control': 'no-store' },
    );
  }

  const ownerUid = typeof order.userId === 'string'
    ? order.userId
    : (typeof order.createdByUid === 'string' ? order.createdByUid : '');
  let trackingTemplate = {};
  if (ownerUid) {
    const settingsSnap = await firestoreGetDoc(
      serviceAccount.projectId,
      accessToken,
      `users/${encodeURIComponent(ownerUid)}/settings/profile`,
    );
    const settings = settingsSnap.exists ? settingsSnap.data || {} : {};
    trackingTemplate = buildTrackingTemplate(settings, ownerUid);
  }

  const bodyPayload = {
    orderNumber: typeof order.orderNumber === 'string' ? order.orderNumber.slice(0, 100) : '',
    status: ['pending', 'in-progress', 'completed', 'cancelled'].includes(order.status) ? order.status : 'pending',
    productName: typeof order.productName === 'string' ? order.productName.slice(0, 160) : 'Pedido personalizado',
    quantity: Number.isSafeInteger(order.quantity) && order.quantity > 0 ? order.quantity : 1,
    deliveryDate: typeof order.deliveryDate === 'string' ? order.deliveryDate.slice(0, 40) : '',
    updatedAt: typeof order.updatedAt === 'string'
      ? order.updatedAt.slice(0, 40)
      : (typeof order.createdAt === 'string' ? order.createdAt.slice(0, 40) : ''),
    shippingStatus: typeof order.shippingStatus === 'string' ? order.shippingStatus.slice(0, 80) : '',
    shippingTrackingNumber: typeof order.shippingTrackingNumber === 'string' ? order.shippingTrackingNumber.slice(0, 120) : '',
    trackingTemplate,
  };

  const response = jsonEdgeResponse(request, bodyPayload, 200, {
    ...corsHeaders,
    'Cache-Control': 'public, max-age=20, s-maxage=20',
    'X-Edge-Cache': 'MISS',
  });
  if (cache && request.method === 'GET') {
    const putPromise = cache.put(cacheKey, buildCacheableResponse(response)).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(putPromise);
  }
  return response;
}

function base64UrlDecodeToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function fetchFirebaseJwks(forceRefresh = false) {
  const nowMs = Date.now();
  if (!forceRefresh && cachedJwks.keys && cachedJwks.expiresAtMs > nowMs) {
    return cachedJwks.keys;
  }
  let response;
  try {
    response = await fetch(FIREBASE_JWKS_URL, { method: 'GET' });
  } catch (err) {
    throw Object.assign(new Error(`Failed to fetch Firebase JWKS: ${err?.message || String(err)}`), {
      isJwksInfraError: true,
    });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Failed to fetch Firebase JWKS (${response.status})`), {
      isJwksInfraError: true,
    });
  }
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 300_000;
  let body;
  try {
    body = await response.json();
  } catch (err) {
    throw Object.assign(new Error(`Invalid Firebase JWKS JSON: ${err?.message || String(err)}`), {
      isJwksInfraError: true,
    });
  }
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  cachedJwks = { keys, expiresAtMs: nowMs + maxAgeMs };
  return keys;
}

export async function verifyFirebaseIdTokenEdge(idToken, projectId) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(headerB64)));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Invalid JWT header');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload?.aud !== projectId || payload?.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Invalid JWT audience or issuer');
  }
  if (typeof payload?.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw new Error('Invalid JWT subject');
  }
  if (!Number.isFinite(payload?.exp) || payload.exp <= nowSec) {
    throw new Error('Expired JWT');
  }
  if (!Number.isFinite(payload?.iat) || payload.iat > nowSec + 300) {
    throw new Error('Invalid JWT iat');
  }

  let keys = await fetchFirebaseJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchFirebaseJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('Unknown JWT kid');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    base64UrlDecodeToBytes(sigB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  if (!verified) throw new Error('Invalid JWT signature');

  return {
    uid: payload.sub,
    auth_time: Number.isFinite(payload.auth_time) ? payload.auth_time : undefined,
  };
}

function getGalleryStoragePathEdge(item, requestedPath) {
  const ownerUid = typeof item?.userId === 'string' ? item.userId : '';
  const candidate = requestedPath || item?.imagePath || item?.imageUrl;
  if (!ownerUid || typeof candidate !== 'string' || !candidate) return null;
  let path = candidate;
  try {
    const parsed = new URL(candidate);
    if (parsed.hostname === 'firebasestorage.googleapis.com') {
      const match = parsed.pathname.match(/\/o\/([^/]+)$/);
      if (!match) return null;
      path = decodeURIComponent(match[1]);
    } else if (parsed.hostname === 'cdn.luisices.com.br' || parsed.hostname === 'cdn-dev.luisices.com.br') {
      path = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    } else {
      return null;
    }
  } catch {
    // Caminho canônico do Storage.
  }
  const validOwnerPath = path.startsWith(`users/${ownerUid}/gallery/`) || path.startsWith(`users/${ownerUid}/orders/`);
  if (!validOwnerPath || path.includes('..') || path.includes('\\') || path.includes('?') || path.includes('#')) {
    return null;
  }
  if (requestedPath && getGalleryStoragePathEdge(item) !== path) return null;
  return path;
}

export function canReadGalleryItemEdge(uid, profile, item) {
  if (!uid || !profile || profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status)) {
    return false;
  }
  if (profile.role === 'admin') return true;
  const canViewGallery = profile.permissions?.gallery === true || profile.permissions?.gallery?.view === true;
  const tenantOwnerId = Object.prototype.hasOwnProperty.call(profile, 'createdBy') ? profile.createdBy : profile.invitedBy;
  const belongsToTenant = item.userId === tenantOwnerId;
  return Boolean(canViewGallery && (item.userId === uid || (profile.role === 'funcionario' && belongsToTenant)));
}

export async function lookupFirebaseAuthUserEdge(projectId, accessToken, uid) {
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ localId: [uid] }),
  });
  if (!response.ok) {
    throw new Error(`Firebase Auth lookup failed (${response.status})`);
  }
  const body = await response.json();
  const user = Array.isArray(body?.users) ? body.users[0] : null;
  return user || null;
}

export async function getCachedProfileEdge(projectId, accessToken, uid) {
  const nowMs = Date.now();
  const hit = cachedProfiles.get(uid);
  if (hit && hit.expiresAtMs > nowMs) {
    return hit.snap;
  }
  const snap = await firestoreGetDoc(
    projectId,
    accessToken,
    `userProfiles/${encodeURIComponent(uid)}`,
  );
  if (snap.exists && snap.data?.active !== false) {
    if (cachedProfiles.size >= 100) cachedProfiles.clear();
    cachedProfiles.set(uid, { snap, expiresAtMs: nowMs + PROFILE_CACHE_TTL_MS });
  }
  return snap;
}

function textEdgeError(status, message, corsHeaders) {
  return new Response(message, {
    status,
    headers: {
      ...corsHeaders,
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Edge-Handler': 'cloudflare-worker',
    },
  });
}

async function handleEdgeGalleryMedia(request, env, corsHeaders) {
  const serviceAccount = parseServiceAccount(env);
  if (!serviceAccount?.projectId) return null;

  const url = new URL(request.url);
  const itemId = url.searchParams.get('itemId') || '';
  const requestedPath = url.searchParams.get('path') || '';
  if (itemId && !/^[A-Za-z0-9_-]{1,150}$/.test(itemId)) {
    return textEdgeError(400, 'Invalid gallery item', corsHeaders);
  }
  if (!itemId && !requestedPath) {
    return textEdgeError(400, 'Gallery image path required', corsHeaders);
  }

  const authHeader = String(request.headers.get('authorization') || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return textEdgeError(401, 'Authentication required', corsHeaders);
  }

  let decoded;
  try {
    decoded = await verifyFirebaseIdTokenEdge(match[1].trim(), serviceAccount.projectId);
  } catch {
    return textEdgeError(401, 'Invalid or revoked session', corsHeaders);
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const [authUser, profileSnap, itemSnap] = await Promise.all([
    lookupFirebaseAuthUserEdge(serviceAccount.projectId, accessToken, decoded.uid),
    getCachedProfileEdge(serviceAccount.projectId, accessToken, decoded.uid),
    itemId
      ? firestoreGetDoc(serviceAccount.projectId, accessToken, `gallery/${encodeURIComponent(itemId)}`)
      : Promise.resolve(null),
  ]);

  if (!authUser || authUser.disabled === true) {
    return textEdgeError(401, 'Invalid or revoked session', corsHeaders);
  }
  const validSinceSec = Number(authUser.validSince);
  if (
    Number.isFinite(validSinceSec)
    && validSinceSec > 0
    && (!Number.isFinite(decoded.auth_time) || decoded.auth_time < validSinceSec)
  ) {
    return textEdgeError(401, 'Invalid or revoked session', corsHeaders);
  }

  if (!profileSnap.exists || (itemId && !itemSnap?.exists)) {
    return textEdgeError(404, 'Gallery image not found', corsHeaders);
  }
  const profile = profileSnap.data || {};
  const item = itemSnap?.data || { userId: decoded.uid, imagePath: requestedPath };
  const passwordChangedMs = typeof profile.passwordChangedAt === 'string'
    ? Date.parse(profile.passwordChangedAt)
    : Number(profile.passwordChangedAt);
  if (
    (profile.tokensValidAfterTime
      && (!Number.isFinite(decoded.auth_time) || decoded.auth_time <= profile.tokensValidAfterTime))
    || (Number.isFinite(passwordChangedMs)
      && (!Number.isFinite(decoded.auth_time) || decoded.auth_time * 1000 < passwordChangedMs))
  ) {
    return textEdgeError(401, 'Session revoked', corsHeaders);
  }
  if (!canReadGalleryItemEdge(decoded.uid, profile, item)) {
    return textEdgeError(403, 'Gallery access denied', corsHeaders);
  }
  const path = getGalleryStoragePathEdge(item, requestedPath || undefined);
  if (!path) {
    return textEdgeError(404, 'Gallery image path is invalid', corsHeaders);
  }
  if (!itemId && !path.startsWith(`users/${decoded.uid}/gallery/`)) {
    return textEdgeError(403, 'Gallery access denied', corsHeaders);
  }

  const bucket = typeof env?.FIREBASE_STORAGE_BUCKET === 'string' && env.FIREBASE_STORAGE_BUCKET.trim()
    ? env.FIREBASE_STORAGE_BUCKET.trim()
    : `${serviceAccount.projectId}.firebasestorage.app`;
  const objectBase = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}`;

  const metaRes = await fetch(objectBase, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (metaRes.status === 404) {
    return textEdgeError(404, 'Gallery image not found', corsHeaders);
  }
  if (!metaRes.ok) {
    throw new Error(`Storage metadata failed (${metaRes.status})`);
  }
  const metadata = await metaRes.json();
  const contentType = String(metadata?.contentType || 'application/octet-stream');
  if (!contentType.startsWith('image/')) {
    return textEdgeError(415, 'Unsupported media type', corsHeaders);
  }

  const mediaHeaders = {
    ...corsHeaders,
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(metadata?.size || 0),
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Edge-Handler': 'cloudflare-worker',
  };
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: mediaHeaders });
  }

  const mediaRes = await fetch(`${objectBase}?alt=media`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (mediaRes.status === 404) {
    return textEdgeError(404, 'Gallery image not found', corsHeaders);
  }
  if (!mediaRes.ok) {
    throw new Error(`Storage media stream failed (${mediaRes.status})`);
  }
  return new Response(mediaRes.body, {
    status: 200,
    headers: mediaHeaders,
  });
}

export async function tryHandleEdgePublicApi(request, env, ctx, corsHeaders) {
  if (!['GET', 'HEAD'].includes(request.method)) return null;
  const { pathname } = new URL(request.url);

  if (pathname === '/api/health') {
    return handleEdgeHealth(request, env, corsHeaders);
  }
  if (pathname === '/api/gallery-media') {
    try {
      return await handleEdgeGalleryMedia(request, env, corsHeaders);
    } catch (err) {
      console.warn('edge_gallery_fallback', { message: err?.message || String(err) });
      return null;
    }
  }
  if (pathname === '/api/public-catalog-products') {
    try {
      return await handleEdgePublicCatalogProducts(request, env, ctx, corsHeaders);
    } catch (err) {
      console.warn('edge_catalog_fallback', { message: err?.message || String(err) });
      return null;
    }
  }
  if (pathname === '/api/public-order-tracking') {
    try {
      return await handleEdgePublicOrderTracking(request, env, ctx, corsHeaders);
    } catch (err) {
      console.warn('edge_tracking_fallback', { message: err?.message || String(err) });
      return null;
    }
  }
  return null;
}

export function resetEdgeTokenCacheForTests() {
  cachedOAuthToken = { clientEmail: '', accessToken: '', expiresAtMs: 0 };
  cachedJwks = { keys: null, expiresAtMs: 0 };
  cachedProfiles.clear();
}
