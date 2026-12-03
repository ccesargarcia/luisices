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
  if (!settings.exists || settingData.storePublished === false) {
    return includeStorefrontSettings
      ? { products: [], storefrontSettings }
      : { products: [] };
  }
  const catalogVersion = settingData.catalogVersion ?? settings.updateTime?.toMillis?.() ?? null;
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
        }
      : { products: publicCatalogCache.products };
  }
  const snapshot = await db.collection('storeProducts')
    .select('name', 'price', 'unitPrice', 'category', 'description', 'imageUrl', 'photoUrl', 'images', 'leadTimeDays', 'badge', 'isCustomizable', 'active', 'status', 'order', 'createdAt')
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
    const rawImage = data.imageUrl || data.photoUrl || (Array.isArray(data.images) ? data.images[0] : '');
    const imageUrl = typeof rawImage === 'string' ? rawImage.trim().slice(0, 2048) : '';
    return [{
      id: doc.id,
      name: String(data.name).slice(0, 200),
      price: priceCents / 100,
      category: typeof data.category === 'string' ? data.category.slice(0, 100) : 'Geral',
      description: typeof data.description === 'string' ? data.description.slice(0, 4000) : '',
      imageUrl,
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
  return includeStorefrontSettings ? { products, storefrontSettings } : { products };
}

module.exports = { handleGetPublicCatalogProducts };
