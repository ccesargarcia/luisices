/** Núcleo puro da leitura do catálogo público da loja (compartilhado entre Cloud Functions e Vercel). */

const CATALOG_CACHE_TTL_MS = 60_000;
let publicCatalogCache = { version: null, products: null, storefrontSettings: null, expiresAt: 0 };

const PUBLIC_STOREFRONT_SETTING_FIELDS = [
  'businessName', 'businessPhone', 'businessTagline', 'featureFlags',
  'instagramColabUrl', 'instagramUrl', 'name', 'storePublished',
  'storeUnpublishMessage', 'tagline', 'websiteUrl', 'whatsappPhone',
  'catalogAboutBadge', 'catalogAboutImageUrl', 'catalogAboutPillar1Text',
  'catalogAboutPillar1Title', 'catalogAboutPillar2Text', 'catalogAboutPillar2Title',
  'catalogAboutPillar3Text', 'catalogAboutPillar3Title', 'catalogAboutPillars',
  'catalogAboutText', 'catalogAboutTitle', 'catalogAdvanceNoticeText',
  'catalogAnnouncement', 'catalogBackgroundStyle', 'catalogBadge', 'catalogBanner',
  'catalogBannerAutoPlay', 'catalogBannerFixed', 'catalogBannerInterval', 'catalogBanners',
  'catalogButtonRadius', 'catalogButtonStyle', 'catalogCardDensity',
  'catalogCategoryFilterStyle', 'catalogCustomSections', 'catalogDefaultSort',
  'catalogFaq1A', 'catalogFaq1Q', 'catalogFaq2A', 'catalogFaq2Q', 'catalogFaq3A',
  'catalogFaq3Q', 'catalogFaq4A', 'catalogFaq4Q', 'catalogFaq5A', 'catalogFaq5Q',
  'catalogFaqBadge', 'catalogFaqItems', 'catalogFaqTitle', 'catalogFeature1Text',
  'catalogFeature1Title', 'catalogFeature2Text', 'catalogFeature2Title',
  'catalogFeature3Text', 'catalogFeature3Title', 'catalogFeature4Text',
  'catalogFeature4Title', 'catalogFeatureItems', 'catalogFeaturesBadge',
  'catalogFeaturesTitle', 'catalogFloatingWhatsAppText', 'catalogFooterBusinessHours',
  'catalogFooterCopyright', 'catalogFooterLocation', 'catalogFooterNotice',
  'catalogFooterText', 'catalogHeaderBackground', 'catalogHeaderBgColor',
  'catalogHeaderHeight', 'catalogHeaderHideText', 'catalogHeaderLogoPosition',
  'catalogHeaderTextColor', 'catalogHeroDescription', 'catalogHeroTitle',
  'catalogHowItWorksBadge', 'catalogHowItWorksStep1Text', 'catalogHowItWorksStep1Title',
  'catalogHowItWorksStep2Text', 'catalogHowItWorksStep2Title', 'catalogHowItWorksStep3Text',
  'catalogHowItWorksStep3Title', 'catalogHowItWorksStep4Text', 'catalogHowItWorksStep4Title',
  'catalogHowItWorksSteps', 'catalogHowItWorksSubtitle', 'catalogHowItWorksTitle',
  'catalogImageAspect', 'catalogLogo', 'catalogMinOrderAmount', 'catalogPixDiscountText',
  'catalogPrimaryColor', 'catalogProductsPerPage', 'catalogShowAbout',
  'catalogShowBadgeBestSeller', 'catalogShowBadgeCustomizable', 'catalogShowBadgeLeadTime',
  'catalogShowBadgeNew', 'catalogShowFaq', 'catalogShowFeatures',
  'catalogShowFloatingWhatsApp', 'catalogShowHero', 'catalogShowHowItWorks',
  'catalogStatusText', 'catalogStoreMode', 'catalogStoreName', 'catalogStoreTagline',
  'catalogTypographyStyle', 'catalogWhatsappCustomizationLabel', 'catalogWhatsappFooter',
  'catalogWhatsappGreeting', 'catalogWhatsappPhone',
];

function legacyGalleryId(url) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `legacy-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function publicGalleryImage(value) {
  const candidate = typeof value === 'string'
    ? { id: legacyGalleryId(value), url: value }
    : value && typeof value === 'object' && !Array.isArray(value)
      ? { id: value.id, url: value.url }
      : null;
  if (!candidate) return null;
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const url = typeof candidate.url === 'string' ? candidate.url.trim() : '';
  if (!id || id.length > 128 || !url || url.length > 2048) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  } catch { return null; }
  return { id, url };
}

function normalizePublicGallery(data) {
  const rawImages = Array.isArray(data.images) ? data.images : [];
  // Definição ÚNICA de galeria canônica (Núcleo A, item 8 — alinhada com
  // firestore.rules): canônico ⟺ `images` é array E `galleryRevision` é
  // inteiro ≥ 0 válido. Os dois campos nascem juntos (create do front/MCP)
  // e são gravados juntos (commit da galeria); doc com um só dos dois é
  // LEGADO e a capa imageUrl/photoUrl volta a ser candidata da galeria.
  const hasCanonicalGallery = Array.isArray(data.images)
    && Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0;
  const imageUrl = typeof data.imageUrl === 'string' ? data.imageUrl.trim() : '';
  const photoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.trim() : '';
  const candidates = hasCanonicalGallery
    ? rawImages
    : [imageUrl, photoUrl, ...rawImages];
  const gallery = [];
  const seenIds = new Set();
  const seenUrls = new Set();
  for (const value of candidates) {
    const image = publicGalleryImage(value);
    if (!image || seenIds.has(image.id) || seenUrls.has(image.url)) continue;
    seenIds.add(image.id);
    seenUrls.add(image.url);
    gallery.push(image);
    if (gallery.length === 6) break;
  }
  return gallery;
}

function selectPublicStorefrontSettings(settings) {
  const publicSettings = {};
  for (const field of PUBLIC_STOREFRONT_SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(settings || {}, field)) {
      publicSettings[field] = settings[field];
    }
  }
  return publicSettings;
}

/** Handler separado para validar projeção e disponibilidade com um Firestore controlado. */
async function handleGetPublicCatalogProducts(_request, {
  getFirestore: getDb,
  isEmulator = process.env.FUNCTIONS_EMULATOR === 'true',
  bypassCache = false,
  includeStorefrontSettings = false,
} = {}) {
  if (typeof getDb !== 'function') {
    throw new Error('getFirestore é obrigatório.');
  }
  const db = getDb();
  const settings = await db.doc('storeSettings/public').get();
  const settingData = settings.exists ? settings.data() || {} : {};
  const storefrontSettings = selectPublicStorefrontSettings(settingData);
  const catalogVersion = settingData.catalogVersion ?? settings.updateTime?.toMillis?.() ?? null;
  if (!settings.exists || settingData.storePublished === false) {
    return includeStorefrontSettings
      ? { products: [], storefrontSettings, catalogVersion }
      : { products: [], catalogVersion };
  }
  if (
    !bypassCache &&
    !isEmulator &&
    publicCatalogCache.products &&
    publicCatalogCache.expiresAt > Date.now() &&
    catalogVersion !== null &&
    publicCatalogCache.version === catalogVersion
  ) {
    return includeStorefrontSettings
      ? {
          products: publicCatalogCache.products,
          storefrontSettings: publicCatalogCache.storefrontSettings || storefrontSettings,
          catalogVersion,
        }
      : { products: publicCatalogCache.products, catalogVersion };
  }
  const snapshot = await db.collection('storeProducts')
    .select('name', 'price', 'unitPrice', 'category', 'description', 'imageUrl', 'photoUrl', 'images', 'galleryRevision', 'leadTimeDays', 'badge', 'isCustomizable', 'active', 'status', 'order', 'createdAt')
    .get();

  const products = snapshot.docs.flatMap((doc) => {
    const data = doc.data() || {};
    const status = data.status || (data.active === false ? 'hidden' : 'active');
    const rawPrice = Number(data.price ?? data.unitPrice);
    const priceCents = Math.round(rawPrice * 100);
    if (!data.name || !Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isSafeInteger(priceCents) || !['active', 'paused'].includes(status)) return [];
    const rawLead = data.leadTimeDays;
    const leadTimeDays = rawLead !== undefined && rawLead !== null && Number.isFinite(Number(rawLead))
      ? Math.max(0, Number(rawLead))
      : 5;
    const images = normalizePublicGallery(data);
    const hasCanonicalGallery = Array.isArray(data.images) && Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0;
    const legacyCover = hasCanonicalGallery ? null : publicGalleryImage(data.imageUrl) || publicGalleryImage(data.photoUrl);
    const imageUrl = images[0]?.url || legacyCover?.url || '';
    return [{
      id: doc.id,
      name: String(data.name).slice(0, 200),
      price: priceCents / 100,
      category: typeof data.category === 'string' ? data.category.slice(0, 100) : 'Geral',
      description: typeof data.description === 'string' ? data.description.slice(0, 4000) : '',
      imageUrl,
      images,
      leadTimeDays,
      badge: typeof data.badge === 'string' ? data.badge.slice(0, 80) : undefined,
      isCustomizable: data.isCustomizable !== false,
      status,
      order: Number.isFinite(Number(data.order)) ? Number(data.order) : undefined,
      createdAt: data.createdAt?.toDate?.()?.toISOString?.() || (typeof data.createdAt === 'string' ? data.createdAt : undefined),
    }];
  });
  if (!isEmulator && catalogVersion !== null) {
    publicCatalogCache = {
      version: catalogVersion,
      products,
      storefrontSettings,
      expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
    };
  }
  return includeStorefrontSettings
    ? { products, storefrontSettings, catalogVersion }
    : { products, catalogVersion };
}

module.exports = { handleGetPublicCatalogProducts };
