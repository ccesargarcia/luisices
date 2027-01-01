import { lazy, Suspense, useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { 
  Search, 
  ShoppingBag, 
  Sun, 
  Moon, 
  Clock, 
  Sparkles, 
  MessageCircle, 
  Check, 
  X, 
  Send, 
  Heart, 
  Instagram, 
  Eye, 
  MapPin, 
  Globe, 
  ArrowUpDown,
  ShieldCheck, 
  Truck,
  Sparkle,
  Tag,
  ShieldAlert,
  ChevronDown,
  SlidersHorizontal,
  HelpCircle,
  Percent,
  Images,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatCurrency } from '../utils/currency';
import { applyStoreSeoMetadata, resetStoreSeoMetadata } from '../utils/storeSeo';
import { buildProductSlug, findProductBySlug } from '../utils/productSlug';
import {
  normalizePhoneForWhatsApp,
  formatPhoneForDisplay,
  generateCatalogOrderWhatsAppMessage,
  generateProductInquiryWhatsAppMessage,
  generateBespokeConsultationWhatsAppMessage,
} from '../utils/whatsapp';
import { BannerCarousel, CatalogBannerItem } from '../components/catalog/BannerCarousel';
import { CatalogProductImage, normalizeCatalogProductImageUrl } from '../components/catalog/CatalogProductImage';
import { CatalogFloatingWhatsApp } from '../components/catalog/CatalogFloatingWhatsApp';
import { acquireCatalogScrollLock } from '../components/catalog/useCatalogDialogA11y';
import type {
  InstitutionalPillarItem,
  InstitutionalStepItem,
  InstitutionalFeatureItem,
  InstitutionalFaqItem,
  InstitutionalCustomSection,
} from '../../services/firebaseSettingsService';
import { secureRandomId } from '../utils/random';
import { toCdnUrl } from '../utils/cdnUtils';
import { CATALOG_PRODUCTS_CACHE_VERSION, isCurrentCatalogProductsCache, normalizeCatalogImages } from '../utils/catalogGallery';
import {
  fetchPublicCatalogSnapshotFresh,
  getPublicCatalogSnapshot,
  normalizeCatalogVersion,
  readBootstrappedStoreSettings,
  readPublicCatalogVersion,
  subscribeCatalogVersion,
  type CatalogVersionToken,
  type PublicCatalogSnapshot,
} from '../utils/publicCatalogApi';
import {
  createCatalogRefreshController,
  shouldWriteCatalogCacheSeed,
} from '../utils/publicCatalogRefreshController';
import { isBetaDashboardRedesignEnabled } from '../utils/betaHost';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';

const CatalogOrderSuccessModal = lazy(() => import('../components/catalog/CatalogOrderSuccessModal').then((module) => ({ default: module.CatalogOrderSuccessModal })));
const CatalogCartDrawer = lazy(() => import('../components/catalog/CatalogCartDrawer').then((module) => ({ default: module.CatalogCartDrawer })));
const CatalogProductPreviewModal = lazy(() => import('../components/catalog/CatalogProductPreviewModal').then((module) => ({ default: module.CatalogProductPreviewModal })));

export interface CatalogProduct {
  id: string;
  name: string;
  category: string;
  price: number;
  description: string;
  leadTimeDays: number;
  imageUrl?: string;
  images: Array<{ id: string; url: string }>;
  badge?: string;
  isCustomizable?: boolean;
  order?: number;
  status?: 'active' | 'paused' | 'hidden';
  createdAt?: string;
}

const CATALOG_PRODUCTS_CACHE_KEY = 'luisices_public_catalog_products_v2';
const LEGACY_CATALOG_PRODUCTS_CACHE_KEY = 'luisices_public_catalog_products_v1';
const CATALOG_PRODUCTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CATALOG_VERSION_SAFETY_NET_STALE_MS = 60_000;

function readCachedCatalogProducts(): CatalogProduct[] {
  try {
    localStorage.removeItem(LEGACY_CATALOG_PRODUCTS_CACHE_KEY);
    const raw = localStorage.getItem(CATALOG_PRODUCTS_CACHE_KEY);
    if (!raw) return [];

    const cached = JSON.parse(raw);
    if (
      !isCurrentCatalogProductsCache(cached) ||
      !Number.isFinite(cached.savedAt) ||
      Date.now() - cached.savedAt > CATALOG_PRODUCTS_CACHE_TTL_MS ||
      !Array.isArray(cached.products)
    ) {
      localStorage.removeItem(CATALOG_PRODUCTS_CACHE_KEY);
      return [];
    }

    return cached.products.filter((product: unknown): product is CatalogProduct =>
      Boolean(product && typeof product === 'object' && !Array.isArray(product)) &&
      typeof (product as CatalogProduct).id === 'string' &&
      typeof (product as CatalogProduct).name === 'string' &&
      typeof (product as CatalogProduct).category === 'string' &&
      Number.isFinite((product as CatalogProduct).price) &&
      ((product as CatalogProduct).imageUrl === undefined || typeof (product as CatalogProduct).imageUrl === 'string')
    ).map((product: CatalogProduct) => {
      const images = normalizeCatalogImages(product.images, product.imageUrl);
      return { ...product, images, imageUrl: images[0]?.url || normalizeCatalogProductImageUrl(product.imageUrl) };
    });
  } catch {
    return [];
  }
}

function getInitialStoreSettingsSnapshot(): { settings: any; hasInitial: boolean } {
  const bootstrapped = readBootstrappedStoreSettings();
  if (bootstrapped) {
    return { settings: bootstrapped, hasInitial: true };
  }
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem('luisices_public_store_settings') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { settings: parsed, hasInitial: true };
      }
    }
  } catch {}
  return { settings: null, hasInitial: false };
}

export interface CartItem {
  id: string;
  product: CatalogProduct;
  quantity: number;
  customName?: string;
}

export const ALL_THEME_CLASSES = ['light', 'dark', 'rose-atelier', 'deep-ocean', 'forest-glow', 'sunset-amber'] as const;

export function applyCatalogTheme(isDark: boolean) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  // 1. Remove qualquer classe residual de temas da plataforma ou anteriores
  ALL_THEME_CLASSES.forEach((cls) => root.classList.remove(cls));

  // 2. Aplica estritamente o tema isolado da loja pública
  if (isDark) {
    root.classList.add('dark');
    root.setAttribute('data-theme', 'dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.add('light');
    root.setAttribute('data-theme', 'light');
    root.style.colorScheme = 'light';
  }
}

export function restoreAdminTheme() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  // 1. Limpa classes isoladas do catálogo
  ALL_THEME_CLASSES.forEach((cls) => root.classList.remove(cls));

  // 2. Restaura com fidelidade absoluta o tema configurado na plataforma administrativa
  try {
    const adminTheme = localStorage.getItem('theme') || 'system';
    if (adminTheme === 'system') {
      const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const effectiveTheme = systemPrefersDark ? 'dark' : 'light';
      root.classList.add(effectiveTheme);
      root.setAttribute('data-theme', effectiveTheme);
      root.style.colorScheme = effectiveTheme;
    } else {
      root.classList.add(adminTheme);
      root.setAttribute('data-theme', adminTheme);
      root.style.colorScheme = adminTheme === 'light' || adminTheme === 'rose-atelier' ? 'light' : 'dark';
    }
  } catch {
    root.classList.add('light');
    root.setAttribute('data-theme', 'light');
    root.style.colorScheme = 'light';
  }
}

export function PublicCatalog() {
  const { productSlug: routeProductSlug } = useParams<{ productSlug?: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const urlProductSlug = useMemo(() => {
    if (routeProductSlug) return routeProductSlug;
    const path = location.pathname.replace(/^\/+|\/+$/g, '');
    if (!path) return null;
    const lower = path.toLowerCase();
    if (lower === 'loja' || lower === 'catalogo' || lower === 'lojinha' || lower === 'catalog') {
      return null;
    }
    const storePrefixMatch = path.match(/^(?:loja|catalogo)\/([^/]+)$/i);
    if (storePrefixMatch) return storePrefixMatch[1];
    return path.includes('/') ? null : path;
  }, [routeProductSlug, location.pathname]);

  const storeBasePath = useMemo(() => {
    const lower = location.pathname.toLowerCase();
    if (lower === '/catalogo' || lower.startsWith('/catalogo/')) return '/catalogo';
    if (lower === '/loja' || lower.startsWith('/loja/')) return '/loja';
    return '';
  }, [location.pathname]);

  // Controle de tema: recupera preferência salva no localStorage para persistir entre recarregamentos
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('luisices_catalog_theme');
      if (saved) return saved === 'dark';
    } catch {}
    return false;
  });

  const initialStoreSnapshot = useMemo(() => getInitialStoreSettingsSnapshot(), []);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<string>(() => {
    const saved = initialStoreSnapshot.settings;
    return saved?.catalogDefaultSort || 'destaque';
  });
  const [expandedFaq, setExpandedFaq] = useState<number | null>(null);
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState<boolean>(false);
  const [isBottomSheetOpen, setIsBottomSheetOpen] = useState<boolean>(false);
  const [bottomSheetSearchQuery, setBottomSheetSearchQuery] = useState<string>('');
  const categoryDropdownRef = useRef<HTMLDivElement>(null);

  // Fecha o dropdown flutuante de categorias ao clicar fora ou pressionar ESC
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        categoryDropdownRef.current &&
        !categoryDropdownRef.current.contains(event.target as Node)
      ) {
        setIsCategoryDropdownOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setIsCategoryDropdownOpen(false);
        setIsBottomSheetOpen(false);
      }
    }
    if (isCategoryDropdownOpen || isBottomSheetOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isCategoryDropdownOpen, isBottomSheetOpen]);

  // Produtos reais carregados em tempo real via Firestore (cache em memória do SDK)
  const [products, setProducts] = useState<CatalogProduct[]>(readCachedCatalogProducts);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [loadingSettings, setLoadingSettings] = useState<boolean>(() => !initialStoreSnapshot.hasInitial);
  const [catalogLoadError, setCatalogLoadError] = useState(false);
  // Retry da carga do catálogo (Núcleo A, item 18): o controlador vive
  // dentro do efeito de carga; o botão "tentar de novo" chama por esta ref.
  const catalogRetryRef = useRef<(() => void) | null>(null);

  // Limpeza de caches obsoletos de produtos no localStorage
  useEffect(() => {
    try {
      localStorage.removeItem('luisices_public_catalog_products');
    } catch {}
  }, []);

  // Informações do negócio e customizações da lojinha (recuperadas do bootstrap HTML/localStorage para evitar CLS no reload)
  const [businessInfo, setBusinessInfo] = useState(() => {
    const saved: any = initialStoreSnapshot.settings;
    const rawBanners = saved?.catalogBanners || saved?.banners;
    const normalizedBanners: CatalogBannerItem[] = Array.isArray(rawBanners) && rawBanners.length > 0
      ? rawBanners.map((b: CatalogBannerItem) => ({
        ...b,
        imageUrl: toCdnUrl(b.imageUrl),
        ...(b.mobileImageUrl ? { mobileImageUrl: toCdnUrl(b.mobileImageUrl) } : {}),
      }))
      : (saved?.catalogBanner || saved?.banner
        ? [{ id: 'b-default', imageUrl: toCdnUrl(saved?.catalogBanner || saved?.banner) }]
        : []);

    return {
      name: saved?.catalogStoreName || saved?.name || saved?.businessName || 'Luisices Papelaria Personalizada',
      tagline: saved?.catalogStoreTagline !== undefined ? saved.catalogStoreTagline : (saved?.tagline || saved?.businessTagline || ''),
      whatsapp: saved?.catalogWhatsappPhone || saved?.whatsappPhone || saved?.businessPhone || saved?.whatsapp || '',
      instagram: saved?.instagramUrl
        ? saved.instagramUrl.replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '')
        : (saved?.instagram || ''),
      instagramColab: saved?.instagramColabUrl
        ? saved.instagramColabUrl.replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '')
        : (saved?.instagramColab || ''),
      website: saved?.websiteUrl || saved?.website || '',
      logo: toCdnUrl(saved?.catalogLogo || saved?.logo) || '',
      banner: toCdnUrl(saved?.catalogBanner || saved?.banner) || '',
      banners: normalizedBanners,
      bannerInterval: Number(saved?.catalogBannerInterval || saved?.bannerInterval) || 5,
      bannerAutoPlay: saved?.catalogBannerAutoPlay !== undefined ? Boolean(saved.catalogBannerAutoPlay) : (saved?.bannerAutoPlay ?? true),
      bannerFixed: saved?.catalogBannerFixed !== undefined ? Boolean(saved.catalogBannerFixed) : (saved?.bannerFixed ?? false),
      headerBackground: toCdnUrl(saved?.catalogHeaderBackground || saved?.headerBackground) || '',
      headerBgColor: saved?.catalogHeaderBgColor || saved?.headerBgColor || '',
      headerTextColor: (saved?.catalogHeaderTextColor || saved?.headerTextColor || 'dark') as 'dark' | 'light',
      headerLogoPosition: (saved?.catalogHeaderLogoPosition || saved?.headerLogoPosition || 'left') as 'left' | 'center' | 'full',
      headerHeight: (saved?.catalogHeaderHeight || saved?.headerHeight || 'normal') as 'compact' | 'normal' | 'large',
      headerHideText: Boolean(saved?.catalogHeaderHideText ?? saved?.headerHideText ?? false),
      categoryFilterStyle: (saved?.catalogCategoryFilterStyle || 'dropdown') as 'dropdown' | 'carousel' | 'bottom_sheet',
      cardDensity: (saved?.catalogCardDensity || 'compact') as 'compact' | 'editorial',
      imageAspect: (saved?.catalogImageAspect || 'square') as 'square' | 'portrait',
      showBadgeCustomizable: saved?.catalogShowBadgeCustomizable !== undefined ? Boolean(saved.catalogShowBadgeCustomizable) : true,
      showBadgeLeadTime: saved?.catalogShowBadgeLeadTime !== undefined ? Boolean(saved.catalogShowBadgeLeadTime) : true,
      showBadgeBestSeller: saved?.catalogShowBadgeBestSeller !== undefined ? Boolean(saved.catalogShowBadgeBestSeller) : true,
      showBadgeNew: saved?.catalogShowBadgeNew !== undefined ? Boolean(saved.catalogShowBadgeNew) : true,
      storeMode: (saved?.catalogStoreMode || 'cart') as 'cart' | 'direct_inquiry' | 'portfolio',
      showFloatingWhatsApp: saved?.catalogShowFloatingWhatsApp !== undefined ? Boolean(saved.catalogShowFloatingWhatsApp) : true,
      floatingWhatsAppText: saved?.catalogFloatingWhatsAppText || 'Fale Conosco no WhatsApp',
      pixDiscountText: saved?.catalogPixDiscountText || '',
      advanceNoticeText: saved?.catalogAdvanceNoticeText || '',
      minOrderAmount: Number(saved?.catalogMinOrderAmount) || 0,
      backgroundStyle: (saved?.catalogBackgroundStyle || 'atmospheric') as 'atmospheric' | 'solid',
      typographyStyle: (saved?.catalogTypographyStyle || 'modern') as 'modern' | 'editorial',
      primaryColor: saved?.catalogPrimaryColor || '',
      buttonRadius: (saved?.catalogButtonRadius || 'md') as 'none' | 'sm' | 'md' | 'lg' | 'full',
      buttonStyle: (saved?.catalogButtonStyle || 'solid') as 'solid' | 'soft' | 'outline',
      defaultSort: (saved?.catalogDefaultSort || 'destaque') as string,
      productsPerPage: saved?.catalogProductsPerPage !== undefined ? Number(saved.catalogProductsPerPage) : 12,
      badge: saved?.catalogBadge !== undefined ? saved.catalogBadge : '',
      statusText: saved?.catalogStatusText !== undefined ? saved.catalogStatusText : '',
      announcement: saved?.catalogAnnouncement !== undefined ? saved.catalogAnnouncement : '',
      showHero: saved?.catalogShowHero !== undefined ? Boolean(saved.catalogShowHero) : (saved?.showHero !== undefined ? Boolean(saved.showHero) : false),
      heroTitle: saved?.catalogHeroTitle || saved?.heroTitle || '',
      heroDescription: saved?.catalogHeroDescription || saved?.heroDescription || '',
      whatsappGreeting: saved?.catalogWhatsappGreeting || saved?.whatsappGreeting || 'Olá! Gostaria de encomendar pelo catálogo do Ateliê:',
      whatsappCustomizationLabel: saved?.catalogWhatsappCustomizationLabel || saved?.whatsappCustomizationLabel || 'Nome/Personalização:',
      whatsappFooter: saved?.catalogWhatsappFooter || saved?.whatsappFooter || 'Poderia me passar as opções de frete/retirada e a chave PIX para confirmar?',
      footerText: saved?.catalogFooterText || saved?.footerText || '',
      footerLocation: saved?.catalogFooterLocation || saved?.footerLocation || '',
      footerBusinessHours: saved?.catalogFooterBusinessHours || saved?.footerBusinessHours || '',
      footerNotice: saved?.catalogFooterNotice || saved?.footerNotice || '',
      footerCopyright: saved?.catalogFooterCopyright || saved?.footerCopyright || `© ${new Date().getFullYear()} Luisices. Todos os direitos reservados.`,

      // 1. Quem Somos
      showAbout: saved?.catalogShowAbout !== undefined ? Boolean(saved.catalogShowAbout) : false,
      aboutBadge: saved?.catalogAboutBadge || '',
      aboutTitle: saved?.catalogAboutTitle || '',
      aboutText: saved?.catalogAboutText || '',
      aboutImageUrl: saved?.catalogAboutImageUrl ? toCdnUrl(saved.catalogAboutImageUrl) : '',
      aboutPillars: (Array.isArray(saved?.catalogAboutPillars) && saved.catalogAboutPillars.length > 0
        ? saved.catalogAboutPillars
        : [
            { id: 'p1', title: saved?.catalogAboutPillar1Title || '', text: saved?.catalogAboutPillar1Text || '' },
            { id: 'p2', title: saved?.catalogAboutPillar2Title || '', text: saved?.catalogAboutPillar2Text || '' },
            { id: 'p3', title: saved?.catalogAboutPillar3Title || '', text: saved?.catalogAboutPillar3Text || '' },
          ]
      ).filter((p: InstitutionalPillarItem) => Boolean(p.title || p.text)),
      aboutPillar1Title: saved?.catalogAboutPillar1Title || '',
      aboutPillar1Text: saved?.catalogAboutPillar1Text || '',
      aboutPillar2Title: saved?.catalogAboutPillar2Title || '',
      aboutPillar2Text: saved?.catalogAboutPillar2Text || '',
      aboutPillar3Title: saved?.catalogAboutPillar3Title || '',
      aboutPillar3Text: saved?.catalogAboutPillar3Text || '',

      // 2. Como Funciona
      showHowItWorks: saved?.catalogShowHowItWorks !== undefined ? Boolean(saved.catalogShowHowItWorks) : false,
      howItWorksBadge: saved?.catalogHowItWorksBadge || '',
      howItWorksTitle: saved?.catalogHowItWorksTitle || '',
      howItWorksSubtitle: saved?.catalogHowItWorksSubtitle || '',
      howItWorksSteps: (Array.isArray(saved?.catalogHowItWorksSteps) && saved.catalogHowItWorksSteps.length > 0
        ? saved.catalogHowItWorksSteps
        : [
            { id: 's1', title: saved?.catalogHowItWorksStep1Title || '', text: saved?.catalogHowItWorksStep1Text || '' },
            { id: 's2', title: saved?.catalogHowItWorksStep2Title || '', text: saved?.catalogHowItWorksStep2Text || '' },
            { id: 's3', title: saved?.catalogHowItWorksStep3Title || '', text: saved?.catalogHowItWorksStep3Text || '' },
            { id: 's4', title: saved?.catalogHowItWorksStep4Title || '', text: saved?.catalogHowItWorksStep4Text || '' },
          ]
      ).filter((st: InstitutionalStepItem) => Boolean(st.title || st.text)),
      howItWorksStep1Title: saved?.catalogHowItWorksStep1Title || '',
      howItWorksStep1Text: saved?.catalogHowItWorksStep1Text || '',
      howItWorksStep2Title: saved?.catalogHowItWorksStep2Title || '',
      howItWorksStep2Text: saved?.catalogHowItWorksStep2Text || '',
      howItWorksStep3Title: saved?.catalogHowItWorksStep3Title || '',
      howItWorksStep3Text: saved?.catalogHowItWorksStep3Text || '',
      howItWorksStep4Title: saved?.catalogHowItWorksStep4Title || '',
      howItWorksStep4Text: saved?.catalogHowItWorksStep4Text || '',

      // 3. Diferenciais
      showFeatures: saved?.catalogShowFeatures !== undefined ? Boolean(saved.catalogShowFeatures) : false,
      featuresBadge: saved?.catalogFeaturesBadge || '',
      featuresTitle: saved?.catalogFeaturesTitle || '',
      featureItems: (Array.isArray(saved?.catalogFeatureItems) && saved.catalogFeatureItems.length > 0
        ? saved.catalogFeatureItems
        : [
            { id: 'f1', title: saved?.catalogFeature1Title || '', text: saved?.catalogFeature1Text || '' },
            { id: 'f2', title: saved?.catalogFeature2Title || '', text: saved?.catalogFeature2Text || '' },
            { id: 'f3', title: saved?.catalogFeature3Title || '', text: saved?.catalogFeature3Text || '' },
            { id: 'f4', title: saved?.catalogFeature4Title || '', text: saved?.catalogFeature4Text || '' },
          ]
      ).filter((f: InstitutionalFeatureItem) => Boolean(f.title || f.text)),
      feature1Title: saved?.catalogFeature1Title || '',
      feature1Text: saved?.catalogFeature1Text || '',
      feature2Title: saved?.catalogFeature2Title || '',
      feature2Text: saved?.catalogFeature2Text || '',
      feature3Title: saved?.catalogFeature3Title || '',
      feature3Text: saved?.catalogFeature3Text || '',
      feature4Title: saved?.catalogFeature4Title || '',
      feature4Text: saved?.catalogFeature4Text || '',

      // 4. FAQ
      showFaq: saved?.catalogShowFaq !== undefined ? Boolean(saved.catalogShowFaq) : false,
      faqBadge: saved?.catalogFaqBadge || '',
      faqTitle: saved?.catalogFaqTitle || '',
      faqItems: (Array.isArray(saved?.catalogFaqItems) && saved.catalogFaqItems.length > 0
        ? saved.catalogFaqItems
        : [
            { id: 'faq1', question: saved?.catalogFaq1Q || '', answer: saved?.catalogFaq1A || '' },
            { id: 'faq2', question: saved?.catalogFaq2Q || '', answer: saved?.catalogFaq2A || '' },
            { id: 'faq3', question: saved?.catalogFaq3Q || '', answer: saved?.catalogFaq3A || '' },
            { id: 'faq4', question: saved?.catalogFaq4Q || '', answer: saved?.catalogFaq4A || '' },
            { id: 'faq5', question: saved?.catalogFaq5Q || '', answer: saved?.catalogFaq5A || '' },
          ]
      ).filter((faq: InstitutionalFaqItem) => Boolean(faq.question || faq.answer)),
      faq1Q: saved?.catalogFaq1Q || '',
      faq1A: saved?.catalogFaq1A || '',
      faq2Q: saved?.catalogFaq2Q || '',
      faq2A: saved?.catalogFaq2A || '',
      faq3Q: saved?.catalogFaq3Q || '',
      faq3A: saved?.catalogFaq3A || '',
      faq4Q: saved?.catalogFaq4Q || '',
      faq4A: saved?.catalogFaq4A || '',
      faq5Q: saved?.catalogFaq5Q || '',
      faq5A: saved?.catalogFaq5A || '',

      // 5. Seções Extras
      customSections: Array.isArray(saved?.catalogCustomSections)
        ? saved.catalogCustomSections.filter((sec: InstitutionalCustomSection) => Boolean(sec.title || sec.content))
        : [],
    };
  });

  // Estado da Sacola com persistência em localStorage
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem('luisices_catalog_cart');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return [];
      return parsed.map((item: any, idx: number) => ({
        ...item,
        id: item.id || `cart-${idx}-${Date.now()}-${secureRandomId()}`,
        quantity: Math.min(100, Math.max(1, Math.floor(Number(item.quantity) || 1))),
        product: item.product && typeof item.product === 'object'
          ? { ...item.product, imageUrl: normalizeCatalogProductImageUrl(item.product.imageUrl) }
          : item.product,
      }));
    } catch {
      return [];
    }
  });

  const [isCartOpen, setIsCartOpen] = useState<boolean>(false);
  const [selectedProductPreview, setSelectedProductPreview] = useState<CatalogProduct | null>(null);
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  const [customerNotes, setCustomerNotes] = useState<string>(() => {
    try { return sessionStorage.getItem('luisices_catalog_customer_notes') || ''; } catch { return ''; }
  });
  const [previewCustomName, setPreviewCustomName] = useState<string>('');
  const [submittedOrderInfo, setSubmittedOrderInfo] = useState<{ orderCode: string; whatsappUrl: string } | null>(null);
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const [logoError, setLogoError] = useState<boolean>(false);
  const [headerBgError, setHeaderBgError] = useState<boolean>(false);

  // Estado de publicação da loja (feature flag principal)
  const [storePublished, setStorePublished] = useState<boolean>(() => {
    const parsed = initialStoreSnapshot.settings;
    return parsed?.storePublished !== undefined ? Boolean(parsed.storePublished) : true;
  });
  const [storeUnpublishMessage, setStoreUnpublishMessage] = useState<string>(() => {
    return initialStoreSnapshot.settings?.storeUnpublishMessage || '';
  });
  const [featureFlags, setFeatureFlags] = useState<Record<string, boolean>>(() => ({
    enableOnlineOrders: true,
    enableDarkMode: true,
    ...(initialStoreSnapshot.settings?.featureFlags || {}),
  }));

  useEffect(() => {
    setLogoError(false);
  }, [businessInfo.logo]);

  useEffect(() => {
    setHeaderBgError(false);
  }, [businessInfo.headerBackground]);

  // 1. Isolar e restaurar fielmente o tema do painel administrativo estritamente no unmount
  useEffect(() => {
    return () => {
      restoreAdminTheme();
    };
  }, []);

  // 2. Aplicação reativa do tema da Loja Pública no DOM e no localStorage
  useEffect(() => {
    applyCatalogTheme(isDarkMode);
    try {
      localStorage.setItem('luisices_catalog_theme', isDarkMode ? 'dark' : 'light');
    } catch {}
  }, [isDarkMode]);

  // 3. Alternar tema Claro / Escuro da lojinha com sincronização imediata
  const toggleTheme = () => {
    setIsDarkMode((prev) => {
      const next = !prev;
      applyCatalogTheme(next);
      try {
        localStorage.setItem('luisices_catalog_theme', next ? 'dark' : 'light');
      } catch {}
      return next;
    });
  };

  // Salvar carrinho
  useEffect(() => {
    try {
      localStorage.setItem('luisices_catalog_cart', JSON.stringify(cart));
    } catch {}
  }, [cart]);

  useEffect(() => {
    try {
      if (customerNotes) sessionStorage.setItem('luisices_catalog_customer_notes', customerNotes);
      else sessionStorage.removeItem('luisices_catalog_customer_notes');
    } catch {}
  }, [customerNotes]);

  // Carregar configurações públicas da loja com cache local inteligente
  const applyStorefrontSettingsRef = useRef<((settings: Record<string, unknown>) => void) | null>(null);

  useEffect(() => {
    let isMounted = true;

    const applySettings = (s: any) => {
      setBusinessInfo((prev: typeof businessInfo) => ({
        name: s.catalogStoreName || s.name || (s.businessName !== undefined && s.businessName !== '' ? s.businessName : prev.name),
        tagline: s.catalogStoreTagline !== undefined ? s.catalogStoreTagline : (s.businessTagline !== undefined ? s.businessTagline : (s.tagline || '')),
        whatsapp: s.catalogWhatsappPhone || s.whatsappPhone || s.businessPhone || '',
        instagram: s.instagramUrl ? s.instagramUrl.replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '') : '',
        instagramColab: s.instagramColabUrl ? s.instagramColabUrl.replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '') : '',
        website: s.websiteUrl || '',
        logo: toCdnUrl(s.catalogLogo) || '',
        banner: toCdnUrl(s.catalogBanner) || '',
        banners: Array.isArray(s.catalogBanners) && s.catalogBanners.length > 0
          ? s.catalogBanners.map((b: CatalogBannerItem) => ({
            ...b,
            imageUrl: toCdnUrl(b.imageUrl),
            ...(b.mobileImageUrl ? { mobileImageUrl: toCdnUrl(b.mobileImageUrl) } : {}),
          }))
          : (s.catalogBanner ? [{ id: 'b-default', imageUrl: toCdnUrl(s.catalogBanner) }] : []),
        bannerInterval: Number(s.catalogBannerInterval) || prev.bannerInterval || 5,
        bannerAutoPlay: s.catalogBannerAutoPlay !== undefined ? Boolean(s.catalogBannerAutoPlay) : true,
        bannerFixed: s.catalogBannerFixed !== undefined ? Boolean(s.catalogBannerFixed) : false,
        headerBackground: toCdnUrl(s.catalogHeaderBackground) || '',
        headerBgColor: s.catalogHeaderBgColor || '',
        headerTextColor: s.catalogHeaderTextColor || 'dark',
        headerLogoPosition: s.catalogHeaderLogoPosition || 'left',
        headerHeight: s.catalogHeaderHeight || 'normal',
        headerHideText: Boolean(s.catalogHeaderHideText),
        categoryFilterStyle: (s.catalogCategoryFilterStyle || prev.categoryFilterStyle || 'dropdown') as 'dropdown' | 'carousel' | 'bottom_sheet',
        cardDensity: (s.catalogCardDensity || prev.cardDensity || 'compact') as 'compact' | 'editorial',
        imageAspect: (s.catalogImageAspect || prev.imageAspect || 'square') as 'square' | 'portrait',
        showBadgeCustomizable: s.catalogShowBadgeCustomizable !== undefined ? Boolean(s.catalogShowBadgeCustomizable) : prev.showBadgeCustomizable,
        showBadgeLeadTime: s.catalogShowBadgeLeadTime !== undefined ? Boolean(s.catalogShowBadgeLeadTime) : prev.showBadgeLeadTime,
        showBadgeBestSeller: s.catalogShowBadgeBestSeller !== undefined ? Boolean(s.catalogShowBadgeBestSeller) : prev.showBadgeBestSeller,
        showBadgeNew: s.catalogShowBadgeNew !== undefined ? Boolean(s.catalogShowBadgeNew) : prev.showBadgeNew,
        storeMode: (s.catalogStoreMode || prev.storeMode || 'cart') as 'cart' | 'direct_inquiry' | 'portfolio',
        showFloatingWhatsApp: s.catalogShowFloatingWhatsApp !== undefined ? Boolean(s.catalogShowFloatingWhatsApp) : prev.showFloatingWhatsApp,
        floatingWhatsAppText: s.catalogFloatingWhatsAppText !== undefined ? s.catalogFloatingWhatsAppText : prev.floatingWhatsAppText,
        pixDiscountText: s.catalogPixDiscountText !== undefined ? s.catalogPixDiscountText : prev.pixDiscountText,
        advanceNoticeText: s.catalogAdvanceNoticeText !== undefined ? s.catalogAdvanceNoticeText : prev.advanceNoticeText,
        minOrderAmount: s.catalogMinOrderAmount !== undefined ? Number(s.catalogMinOrderAmount) : prev.minOrderAmount,
        backgroundStyle: (s.catalogBackgroundStyle || prev.backgroundStyle || 'atmospheric') as 'atmospheric' | 'solid',
        typographyStyle: (s.catalogTypographyStyle || prev.typographyStyle || 'modern') as 'modern' | 'editorial',
        primaryColor: s.catalogPrimaryColor || prev.primaryColor || '',
        buttonRadius: (s.catalogButtonRadius || prev.buttonRadius || 'md') as 'none' | 'sm' | 'md' | 'lg' | 'full',
        buttonStyle: (s.catalogButtonStyle || prev.buttonStyle || 'solid') as 'solid' | 'soft' | 'outline',
        defaultSort: (s.catalogDefaultSort || prev.defaultSort || 'destaque') as string,
        productsPerPage: s.catalogProductsPerPage !== undefined ? Number(s.catalogProductsPerPage) : (prev.productsPerPage ?? 12),
        badge: s.catalogBadge !== undefined ? s.catalogBadge : '',
        statusText: s.catalogStatusText !== undefined ? s.catalogStatusText : '',
        announcement: s.catalogAnnouncement !== undefined ? s.catalogAnnouncement : '',
        heroTitle: s.catalogHeroTitle !== undefined ? s.catalogHeroTitle : '',
        heroDescription: s.catalogHeroDescription !== undefined ? s.catalogHeroDescription : '',
        showHero: s.catalogShowHero !== undefined ? Boolean(s.catalogShowHero) : false,
        whatsappGreeting: s.catalogWhatsappGreeting || prev.whatsappGreeting,
        whatsappCustomizationLabel: s.catalogWhatsappCustomizationLabel || prev.whatsappCustomizationLabel,
        whatsappFooter: s.catalogWhatsappFooter || prev.whatsappFooter,
        footerText: s.catalogFooterText !== undefined ? s.catalogFooterText : '',
        footerLocation: s.catalogFooterLocation !== undefined ? s.catalogFooterLocation : '',
        footerBusinessHours: s.catalogFooterBusinessHours !== undefined ? s.catalogFooterBusinessHours : '',
        footerNotice: s.catalogFooterNotice !== undefined ? s.catalogFooterNotice : '',
        footerCopyright: s.catalogFooterCopyright !== undefined ? s.catalogFooterCopyright : prev.footerCopyright,

        // 1. Quem Somos
        showAbout: s.catalogShowAbout !== undefined ? Boolean(s.catalogShowAbout) : false,
        aboutBadge: s.catalogAboutBadge || '',
        aboutTitle: s.catalogAboutTitle || '',
        aboutText: s.catalogAboutText || '',
        aboutImageUrl: toCdnUrl(s.catalogAboutImageUrl) || '',
        aboutPillars: (Array.isArray(s.catalogAboutPillars) && s.catalogAboutPillars.length > 0
          ? s.catalogAboutPillars
          : [
              { id: 'p1', title: s.catalogAboutPillar1Title || '', text: s.catalogAboutPillar1Text || '' },
              { id: 'p2', title: s.catalogAboutPillar2Title || '', text: s.catalogAboutPillar2Text || '' },
              { id: 'p3', title: s.catalogAboutPillar3Title || '', text: s.catalogAboutPillar3Text || '' },
            ]
        ).filter((p: InstitutionalPillarItem) => Boolean(p.title || p.text)),
        aboutPillar1Title: s.catalogAboutPillar1Title || '',
        aboutPillar1Text: s.catalogAboutPillar1Text || '',
        aboutPillar2Title: s.catalogAboutPillar2Title || '',
        aboutPillar2Text: s.catalogAboutPillar2Text || '',
        aboutPillar3Title: s.catalogAboutPillar3Title || '',
        aboutPillar3Text: s.catalogAboutPillar3Text || '',

        // 2. Como Funciona
        showHowItWorks: s.catalogShowHowItWorks !== undefined ? Boolean(s.catalogShowHowItWorks) : false,
        howItWorksBadge: s.catalogHowItWorksBadge || '',
        howItWorksTitle: s.catalogHowItWorksTitle || '',
        howItWorksSubtitle: s.catalogHowItWorksSubtitle || '',
        howItWorksSteps: (Array.isArray(s.catalogHowItWorksSteps) && s.catalogHowItWorksSteps.length > 0
          ? s.catalogHowItWorksSteps
          : [
              { id: 's1', title: s.catalogHowItWorksStep1Title || '', text: s.catalogHowItWorksStep1Text || '' },
              { id: 's2', title: s.catalogHowItWorksStep2Title || '', text: s.catalogHowItWorksStep2Text || '' },
              { id: 's3', title: s.catalogHowItWorksStep3Title || '', text: s.catalogHowItWorksStep3Text || '' },
              { id: 's4', title: s.catalogHowItWorksStep4Title || '', text: s.catalogHowItWorksStep4Text || '' },
            ]
        ).filter((st: InstitutionalStepItem) => Boolean(st.title || st.text)),
        howItWorksStep1Title: s.catalogHowItWorksStep1Title || '',
        howItWorksStep1Text: s.catalogHowItWorksStep1Text || '',
        howItWorksStep2Title: s.catalogHowItWorksStep2Title || '',
        howItWorksStep2Text: s.catalogHowItWorksStep2Text || '',
        howItWorksStep3Title: s.catalogHowItWorksStep3Title || '',
        howItWorksStep3Text: s.catalogHowItWorksStep3Text || '',
        howItWorksStep4Title: s.catalogHowItWorksStep4Title || '',
        howItWorksStep4Text: s.catalogHowItWorksStep4Text || '',

        // 3. Diferenciais
        showFeatures: s.catalogShowFeatures !== undefined ? Boolean(s.catalogShowFeatures) : false,
        featuresBadge: s.catalogFeaturesBadge || '',
        featuresTitle: s.catalogFeaturesTitle || '',
        featureItems: (Array.isArray(s.catalogFeatureItems) && s.catalogFeatureItems.length > 0
          ? s.catalogFeatureItems
          : [
              { id: 'f1', title: s.catalogFeature1Title || '', text: s.catalogFeature1Text || '' },
              { id: 'f2', title: s.catalogFeature2Title || '', text: s.catalogFeature2Text || '' },
              { id: 'f3', title: s.catalogFeature3Title || '', text: s.catalogFeature3Text || '' },
              { id: 'f4', title: s.catalogFeature4Title || '', text: s.catalogFeature4Text || '' },
            ]
        ).filter((f: InstitutionalFeatureItem) => Boolean(f.title || f.text)),
        feature1Title: s.catalogFeature1Title || '',
        feature1Text: s.catalogFeature1Text || '',
        feature2Title: s.catalogFeature2Title || '',
        feature2Text: s.catalogFeature2Text || '',
        feature3Title: s.catalogFeature3Title || '',
        feature3Text: s.catalogFeature3Text || '',
        feature4Title: s.catalogFeature4Title || '',
        feature4Text: s.catalogFeature4Text || '',

        // 4. FAQ
        showFaq: s.catalogShowFaq !== undefined ? Boolean(s.catalogShowFaq) : false,
        faqBadge: s.catalogFaqBadge || '',
        faqTitle: s.catalogFaqTitle || '',
        faqItems: (Array.isArray(s.catalogFaqItems) && s.catalogFaqItems.length > 0
          ? s.catalogFaqItems
          : [
              { id: 'faq1', question: s.catalogFaq1Q || '', answer: s.catalogFaq1A || '' },
              { id: 'faq2', question: s.catalogFaq2Q || '', answer: s.catalogFaq2A || '' },
              { id: 'faq3', question: s.catalogFaq3Q || '', answer: s.catalogFaq3A || '' },
              { id: 'faq4', question: s.catalogFaq4Q || '', answer: s.catalogFaq4A || '' },
              { id: 'faq5', question: s.catalogFaq5Q || '', answer: s.catalogFaq5A || '' },
            ]
        ).filter((faq: InstitutionalFaqItem) => Boolean(faq.question || faq.answer)),
        faq1Q: s.catalogFaq1Q || '',
        faq1A: s.catalogFaq1A || '',
        faq2Q: s.catalogFaq2Q || '',
        faq2A: s.catalogFaq2A || '',
        faq3Q: s.catalogFaq3Q || '',
        faq3A: s.catalogFaq3A || '',
        faq4Q: s.catalogFaq4Q || '',
        faq4A: s.catalogFaq4A || '',
        faq5Q: s.catalogFaq5Q || '',
        faq5A: s.catalogFaq5A || '',

        // 5. Seções Extras
        customSections: Array.isArray(s.catalogCustomSections)
          ? s.catalogCustomSections.filter((sec: InstitutionalCustomSection) => Boolean(sec.title || sec.content))
          : [],
      }));

      setStorePublished(s.storePublished !== undefined ? Boolean(s.storePublished) : true);
      setStoreUnpublishMessage(s.storeUnpublishMessage || '');
      if (s.featureFlags && typeof s.featureFlags === 'object') {
        setFeatureFlags((prev) => ({ ...prev, ...s.featureFlags }));
      }
    };
    applyStorefrontSettingsRef.current = applySettings;

    // Tentar carregar do bootstrap HTML ou cache local primeiro para renderização imediata
    if (initialStoreSnapshot.settings) {
      setLoadingSettings(false);
    } else {
      try {
        const cached = localStorage.getItem('luisices_public_store_settings');
        if (cached) {
          applySettings(JSON.parse(cached));
          setLoadingSettings(false);
        }
      } catch {}
    }

    getPublicCatalogSnapshot()
      .then(async ({ storefrontSettings }) => {
        if (!isMounted) return;
        if (storefrontSettings) {
          try {
            localStorage.setItem('luisices_public_store_settings', JSON.stringify(storefrontSettings));
          } catch {}
          applySettings(storefrontSettings);
          return;
        }

        // Compatibilidade temporária com respostas antigas do endpoint público.
        const [{ doc, getDoc }, { db, legacyFirestoreCacheCleanup }] = await Promise.all([
          import('firebase/firestore'),
          import('../../lib/firebasePublicCatalog').then(({ publicCatalogDb, legacyFirestoreCacheCleanup }) => ({
            db: publicCatalogDb,
            legacyFirestoreCacheCleanup,
          })),
        ]);
        await legacyFirestoreCacheCleanup;
        const publicSettingsSnap = await getDoc(doc(db, 'storeSettings', 'public'));
        if (isMounted && publicSettingsSnap.exists()) {
          const s = publicSettingsSnap.data();
          try {
            localStorage.setItem('luisices_public_store_settings', JSON.stringify(s));
          } catch {}
          applySettings(s);
        }
      })
      .catch((settingsErr) => {
        console.warn('Configurações públicas locais em uso:', settingsErr);
      })
      .finally(() => {
        if (isMounted) setLoadingSettings(false);
      });

    return () => {
      isMounted = false;
    };
  }, [initialStoreSnapshot.settings]);

  // Carregar apenas a projeção pública filtrada pelo backend e reagir a catalogVersion em tempo real.
  useEffect(() => {
    let isMounted = true;
    let lastListenerSnapshotAt = Date.now();
    let lastSafetyNetCheckAt = 0;

    const processProducts = (
      docs: Array<{ id: string; data: () => any }>,
      appliedVersion?: CatalogVersionToken | null,
    ) => {
      const storeList: CatalogProduct[] = [];
      docs.forEach((d) => {
        const data = d.data();
        const computedStatus = data.status || (data.active === false ? 'hidden' : 'active');
        if (data.name && Number(data.price ?? data.unitPrice) > 0 && computedStatus !== 'hidden') {
          const rawLead = data.leadTimeDays;
          const leadTimeDays = rawLead !== undefined && rawLead !== null && !isNaN(Number(rawLead))
            ? Math.max(0, Number(rawLead))
            : 5;
          const hasCanonicalGallery = Array.isArray(data.images) && Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0;
          const rawImg = hasCanonicalGallery ? '' : data.imageUrl || data.photoUrl;
          const images = normalizeCatalogImages(data.images, rawImg, hasCanonicalGallery);
          storeList.push({
            id: d.id,
            name: data.name,
            category: data.category || 'Geral',
            price: Number(data.price ?? data.unitPrice) || 0,
            description: data.description || 'Produto artesanal confeccionado com carinho sob encomenda.',
            leadTimeDays,
            imageUrl: images[0]?.url || normalizeCatalogProductImageUrl(toCdnUrl(rawImg)),
            images,
            badge: data.badge || undefined,
            isCustomizable: data.isCustomizable ?? true,
            order: data.order !== undefined ? Number(data.order) : undefined,
            status: computedStatus,
            createdAt: data.createdAt?.toDate?.()?.toISOString() ?? (typeof data.createdAt === 'string' ? data.createdAt : undefined),
          });
        }
      });

      // Ordenar produtos por prioridade configurada (ordem do ateliê ou mais recentes primeiro)
      storeList.sort((a, b) => {
        if (a.order !== undefined && b.order !== undefined && a.order !== b.order) {
          return a.order - b.order;
        }
        if (a.order !== undefined && b.order === undefined) return -1;
        if (a.order === undefined && b.order !== undefined) return 1;
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });

      if (!isMounted) return;
      setProducts(storeList);
      setLoadingProducts(false);
      setCatalogLoadError(false);
      try {
        const existingRaw = localStorage.getItem(CATALOG_PRODUCTS_CACHE_KEY);
        if (shouldWriteCatalogCacheSeed(existingRaw, appliedVersion)) {
          const cacheRecord: Record<string, unknown> = {
            version: CATALOG_PRODUCTS_CACHE_VERSION,
            savedAt: Date.now(),
            products: storeList,
          };
          if (appliedVersion !== null && appliedVersion !== undefined) {
            cacheRecord.catalogVersion = appliedVersion;
          }
          localStorage.setItem(CATALOG_PRODUCTS_CACHE_KEY, JSON.stringify(cacheRecord));
        }
        localStorage.removeItem(LEGACY_CATALOG_PRODUCTS_CACHE_KEY);
      } catch {}

      // Sincronizar carrinho: atualizar dados/preços vigentes e remover itens que foram excluídos da vitrine
      setCart((prevCart) => {
        if (!prevCart || prevCart.length === 0) return prevCart;
        const updatedCart: CartItem[] = [];
        for (const item of prevCart) {
          const current = storeList.find((p) => p.id === item.product.id);
          if (current) {
            updatedCart.push({
              ...item,
              product: current,
            });
          }
        }
        return updatedCart;
      });
    };

    const controller = createCatalogRefreshController({
      fetchInitial: getPublicCatalogSnapshot,
      // Retry manual ("tentar de novo") sempre busca um snapshot novo, sem
      // depender de uma resposta inicial compartilhada por chamadas simultâneas.
      fetchInitialRetry: () => fetchPublicCatalogSnapshotFresh(),
      fetchInitialFallback: async () => {
        const { getPublicCatalogProductsWithVersion } = await import('../../services/firebasePublicCatalogProducts');
        const paired = await getPublicCatalogProductsWithVersion();
        const snapshot: PublicCatalogSnapshot = {
          products: paired.products.map((product) => ({ ...product })),
        };
        const pairedVersion = normalizeCatalogVersion(paired.catalogVersion);
        if (pairedVersion !== null) {
          snapshot.catalogVersion = pairedVersion;
        }
        return snapshot;
      },
      fetchFresh: (version) => fetchPublicCatalogSnapshotFresh({ version }),
      applyStorefrontSettings: (settings) => {
        try {
          localStorage.setItem('luisices_public_store_settings', JSON.stringify(settings));
        } catch {}
        applyStorefrontSettingsRef.current?.(settings);
      },
      applySnapshot: (snapshot, appliedVersion) => {
        processProducts(
          snapshot.products.map((product) => ({ id: product.id, data: () => product })),
          appliedVersion,
        );
      },
      onInitialError: (err) => {
        console.warn('Erro ao carregar produtos da vitrine pública (inicial e fallback):', err);
        setCatalogLoadError(true);
        setLoadingProducts(false);
      },
      onRefreshError: (err, version) => {
        console.warn(`Erro ao atualizar vitrine para catalogVersion ${String(version)}; mantendo lista atual:`, err);
      },
      isMounted: () => isMounted,
    });

    catalogRetryRef.current = () => {
      setCatalogLoadError(false);
      setLoadingProducts(true);
      void controller.retryInitialLoad();
    };
    void controller.startInitialLoad();

    const unsubscribeVersion = subscribeCatalogVersion(
      (version) => {
        controller.onVersion(version);
      },
      () => {
        lastListenerSnapshotAt = Date.now();
      },
    );

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastListenerSnapshotAt <= CATALOG_VERSION_SAFETY_NET_STALE_MS) return;
      if (now - lastSafetyNetCheckAt <= CATALOG_VERSION_SAFETY_NET_STALE_MS) return;
      lastSafetyNetCheckAt = now;
      void readPublicCatalogVersion().then((version) => {
        if (!isMounted || version === null) return;
        lastListenerSnapshotAt = Date.now();
        controller.onVersion(version, { retryIfUnapplied: true });
      });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      catalogRetryRef.current = null;
      unsubscribeVersion();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);



  // Travar o scroll de fundo enquanto modal, sacola ou gaveta estiverem abertos
  const isAnyModalOpen = Boolean(isCartOpen || selectedProductPreview || submittedOrderInfo || isBottomSheetOpen);

  useEffect(() => {
    if (!isAnyModalOpen) return;
    return acquireCatalogScrollLock();
  }, [isAnyModalOpen]);

  const lastUrlMatchedIdRef = useRef<string | null>(null);

  const handleClosePreview = useCallback(() => {
    lastUrlMatchedIdRef.current = null;
    setSelectedProductPreview(null);
    if (urlProductSlug) {
      navigate(storeBasePath || '/', { replace: true });
    }
  }, [urlProductSlug, navigate, storeBasePath]);

  useEffect(() => {
    if (!urlProductSlug) {
      lastUrlMatchedIdRef.current = null;
      setSelectedProductPreview(null);
      return;
    }
    if (products.length === 0 && loadingProducts) return;
    const matched = findProductBySlug(products, urlProductSlug);
    if (matched && matched.status !== 'paused') {
      if (lastUrlMatchedIdRef.current !== matched.id) {
        lastUrlMatchedIdRef.current = matched.id;
        setPreviewCustomName('');
      }
      setSelectedProductPreview((prev) => (prev === matched ? prev : matched));
    } else if (!loadingProducts || matched?.status === 'paused') {
      lastUrlMatchedIdRef.current = null;
      setSelectedProductPreview(null);
    }
  }, [urlProductSlug, products, loadingProducts]);

  useEffect(() => {
    applyStoreSeoMetadata({
      storeName: businessInfo.name,
      tagline: businessInfo.tagline,
      logo: businessInfo.logo,
      banner: businessInfo.banner,
      instagram: businessInfo.instagram,
      website: businessInfo.website,
      products: products.map((product) => ({
        id: product.id,
        name: product.name,
        description: product.description,
        price: product.price,
        imageUrl: product.imageUrl,
        status: product.status,
        category: product.category,
      })),
      activeProduct: selectedProductPreview
        ? {
            id: selectedProductPreview.id,
            name: selectedProductPreview.name,
            description: selectedProductPreview.description,
            price: selectedProductPreview.price,
            imageUrl: selectedProductPreview.imageUrl,
            status: selectedProductPreview.status,
            category: selectedProductPreview.category,
          }
        : null,
    });
  }, [
    businessInfo.name,
    businessInfo.tagline,
    businessInfo.logo,
    businessInfo.banner,
    businessInfo.instagram,
    businessInfo.website,
    products,
    selectedProductPreview,
  ]);

  useEffect(() => {
    return () => {
      resetStoreSeoMetadata();
    };
  }, []);

  // Fechar gaveta de categorias ou dropdown com a tecla Escape.
  // Os diálogos (sacola, prévia e sucesso) têm pilha LIFO própria em useCatalogDialogA11y.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (submittedOrderInfo || selectedProductPreview || isCartOpen) return;
      if (isBottomSheetOpen) {
        setIsBottomSheetOpen(false);
      } else if (isCategoryDropdownOpen) {
        setIsCategoryDropdownOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedProductPreview, isCartOpen, submittedOrderInfo, isBottomSheetOpen, isCategoryDropdownOpen]);

  // Categorias dinâmicas derivadas dos produtos
  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    const unique = Array.from(set).sort((a, b) => a.localeCompare(b));
    return ['todos', ...unique];
  }, [products]);

  // Helpers para Seleção Múltipla de Categorias
  const isAllCategories = selectedCategories.length === 0 || selectedCategories.includes('todos');

  const isCategorySelected = useCallback((cat: string) => {
    if (cat.toLowerCase() === 'todos') {
      return isAllCategories;
    }
    return !isAllCategories && selectedCategories.some((c) => c.toLowerCase() === cat.toLowerCase());
  }, [isAllCategories, selectedCategories]);

  const toggleCategory = useCallback((cat: string) => {
    if (cat.toLowerCase() === 'todos') {
      setSelectedCategories([]);
      return;
    }
    setSelectedCategories((prev) => {
      const isSelected = prev.some((c) => c.toLowerCase() === cat.toLowerCase());
      if (isSelected) {
        return prev.filter((c) => c.toLowerCase() !== cat.toLowerCase());
      } else {
        const clean = prev.filter((c) => c.toLowerCase() !== 'todos');
        return [...clean, cat];
      }
    });
  }, []);

  const removeCategory = useCallback((cat: string) => {
    setSelectedCategories((prev) => prev.filter((c) => c.toLowerCase() !== cat.toLowerCase()));
  }, []);

  const clearCategories = useCallback(() => {
    setSelectedCategories([]);
  }, []);

  // Contadores dinâmicos de produtos por categoria em tempo real
  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = { todos: products.length };
    products.forEach((p) => {
      if (p.category) {
        const cat = p.category;
        map[cat] = (map[cat] || 0) + 1;
      }
    });
    return map;
  }, [products]);

  // Lista de temas filtrada na busca interna da Gaveta / Bottom Sheet
  const filteredCategoriesForSheet = useMemo(() => {
    if (!bottomSheetSearchQuery.trim()) return categories;
    const q = bottomSheetSearchQuery.toLowerCase().trim();
    return categories.filter((c) =>
      c === 'todos' ? 'todos os temas & ocasiões todas as peças'.includes(q) : c.toLowerCase().includes(q)
    );
  }, [categories, bottomSheetSearchQuery]);

  // Filtragem dinâmica e ordenação com suporte a Seleção Múltipla de Temas
  const filteredProducts = useMemo(() => {
    let list = products.filter((prod) => {
      const matchesCat = isAllCategories || selectedCategories.some((c) => c.toLowerCase() === prod.category.toLowerCase());
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch = !q || prod.name.toLowerCase().includes(q) || prod.description.toLowerCase().includes(q) || prod.category.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });

    switch (sortBy) {
      case 'preco-menor':
        list.sort((a, b) => a.price - b.price);
        break;
      case 'preco-maior':
        list.sort((a, b) => b.price - a.price);
        break;
      case 'nome-az':
        list.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'prazo':
        list.sort((a, b) => a.leadTimeDays - b.leadTimeDays);
        break;
      default:
        // 'destaque' mantém a ordem natural
        break;
    }

    return list;
  }, [products, isAllCategories, selectedCategories, searchQuery, sortBy]);

  // Paginação / Limite de Produtos Carregados
  const effectivePageSize = useMemo(() => {
    if (businessInfo.productsPerPage === 0) return 999999;
    return businessInfo.productsPerPage || 12;
  }, [businessInfo.productsPerPage]);

  const [visibleCount, setVisibleCount] = useState<number>(effectivePageSize);

  // Resetar contagem visível ao alterar filtros de busca, categoria, ordenação ou tamanho de página
  useEffect(() => {
    setVisibleCount(effectivePageSize);
  }, [effectivePageSize, isAllCategories, selectedCategories, searchQuery, sortBy]);

  const displayedProducts = useMemo(() => {
    if (effectivePageSize >= 999999) return filteredProducts;
    return filteredProducts.slice(0, visibleCount);
  }, [filteredProducts, visibleCount, effectivePageSize]);

  // Cálculos do Carrinho
  const totalItemsCount = useMemo(() => cart.reduce((acc, item) => acc + item.quantity, 0), [cart]);
  const subtotal = useMemo(() => cart.reduce((acc, item) => acc + item.product.price * item.quantity, 0), [cart]);

  // Higienização de links externos para prevenir esquemas maliciosos (ex: javascript:)
  const sanitizedWebsiteUrl = useMemo(() => {
    if (!businessInfo.website) return null;
    const trimmed = businessInfo.website.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+/i.test(trimmed) && !trimmed.includes(':')) {
      return `https://${trimmed}`;
    }
    return null;
  }, [businessInfo.website]);

  const cleanInstagram = useMemo(() => {
    if (!businessInfo.instagram) return '';
    return businessInfo.instagram.replace(/[^a-zA-Z0-9._]/g, '');
  }, [businessInfo.instagram]);

  const cleanInstagramColab = useMemo(() => {
    if (!businessInfo.instagramColab) return '';
    return businessInfo.instagramColab.replace(/[^a-zA-Z0-9._]/g, '');
  }, [businessInfo.instagramColab]);

  // Ações da Sacola
  const addToCart = useCallback((product: CatalogProduct, customName?: string, quantity: number = 1) => {
    if (featureFlags.enableOnlineOrders === false) return;
    const trimmedCustom = (customName || '').trim();
    setCart((prev) => {
      const existingIndex = prev.findIndex(
        (item) => item.product.id === product.id && (item.customName || '').trim() === trimmedCustom
      );
      if (existingIndex > -1) {
        return prev.map((item, idx) =>
          idx === existingIndex ? { ...item, quantity: Math.min(100, item.quantity + quantity) } : item
        );
      }
      const newItemId = `item-${Date.now()}-${secureRandomId()}`;
      return [...prev, { id: newItemId, product, quantity, customName: trimmedCustom || undefined }];
    });
  }, [featureFlags.enableOnlineOrders]);

  const updateQuantity = useCallback((cartItemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.id === cartItemId) {
            const newQ = item.quantity + delta;
            return newQ > 100 ? { ...item, quantity: 100 } : newQ > 0 ? { ...item, quantity: newQ } : null;
          }
          return item;
        })
        .filter(Boolean) as CartItem[]
    );
  }, []);

  const removeFromCart = useCallback((cartItemId: string) => {
    setCart((prev) => prev.filter((item) => item.id !== cartItemId));
  }, []);

  // Consultoria dinâmica sobre projetos sob medida
  const handleOpenBespokeWhatsApp = useCallback(() => {
    const cleanPhone = normalizePhoneForWhatsApp(businessInfo.whatsapp);
    if (!cleanPhone) {
      alert('O número de WhatsApp da loja ainda não foi configurado pelo ateliê.');
      return;
    }
    const catLabel = !isAllCategories ? selectedCategories.join(', ') : undefined;
    const msg = generateBespokeConsultationWhatsAppMessage({
      businessName: businessInfo.name,
      category: catLabel,
    });
    const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [businessInfo.whatsapp, businessInfo.name, isAllCategories, selectedCategories]);

  const getCheckoutIdempotencyKey = (fingerprint: string): string => {
    const storageKey = 'luisices_catalog_checkout_attempt';
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (stored?.fingerprint === fingerprint && typeof stored.key === 'string') return stored.key;
      const key = `pub_${Date.now()}_${secureRandomId()}`;
      sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key }));
      return key;
    } catch {
      return `pub_${Date.now()}_${secureRandomId()}`;
    }
  };

  // Envio de Pedido no WhatsApp com Deep Link formatado e registro no histórico
  const handleSendToWhatsApp = async () => {
    if (submittingOrder) return;

    const cleanPhone = normalizePhoneForWhatsApp(businessInfo.whatsapp);
    if (!cleanPhone) {
      alert('O número de WhatsApp da loja ainda não foi configurado pelo ateliê. Por favor, entre em contato através das redes sociais ou site.');
      return;
    }

    setSubmittingOrder(true);

    // Registrar no histórico de pedidos do Firestore via Cloud Function confiável
    try {
      const checkoutFingerprint = JSON.stringify({
        items: cart.map((item) => ({
          productId: item.product.id,
          quantity: item.quantity,
          customName: (item.customName || '').trim(),
        })),
        customerNotes: customerNotes.trim(),
      });
      const { firebaseCatalogOrderService } = await import('../../services/firebaseCatalogOrderService');
      const receipt = await firebaseCatalogOrderService.createCatalogOrder({
        orderCode: '',
        idempotencyKey: getCheckoutIdempotencyKey(checkoutFingerprint),
        customerNotes: customerNotes.trim() || undefined,
        items: cart.map((item) => {
          const itemData: any = {
            productId: item.product.id,
            productName: item.product.name,
            price: item.product.price,
            quantity: item.quantity,
            leadTimeDays: item.product.leadTimeDays,
          };
          if (item.customName && item.customName.trim()) {
            itemData.customName = item.customName.trim();
          }
          if (item.product.imageUrl) {
            itemData.imageUrl = item.product.imageUrl;
          }
          return itemData;
        }),
        totalItems: totalItemsCount,
        subtotal,
        status: 'received',
      });

      const officialOrderCode = receipt.orderCode;
      const officialSubtotal = typeof receipt.subtotal === 'number' ? receipt.subtotal : subtotal;

      const msg = generateCatalogOrderWhatsAppMessage({
        orderCode: officialOrderCode,
        businessName: businessInfo.name,
        items: cart.map((item) => ({
          name: item.product.name,
          price: item.product.price,
          quantity: item.quantity,
          leadTimeDays: item.product.leadTimeDays,
          customName: item.customName,
          category: item.product.category,
        })),
        subtotal: officialSubtotal,
        customerNotes,
        greeting: businessInfo.whatsappGreeting,
        footer: businessInfo.whatsappFooter,
        customizationLabel: businessInfo.whatsappCustomizationLabel,
      });

      const encoded = encodeURIComponent(msg);
      const whatsappUrl = `https://wa.me/${cleanPhone}?text=${encoded}`;

      // Tentar abrir o WhatsApp na nova aba; se o navegador bloquear o popup, o modal fornece o botão direto
      let popupBlocked = false;
      try {
        const popup = window.open(whatsappUrl, '_blank');
        if (!popup || popup.closed || typeof popup.closed === 'undefined') {
          popupBlocked = true;
        }
      } catch {
        popupBlocked = true;
      }

      // Abre o modal de confirmação com o código oficial retornado pelo servidor
      setSubmittedOrderInfo({ orderCode: officialOrderCode, whatsappUrl });

      if (popupBlocked) {
        toast.info('Clique no botão abaixo para abrir a conversa no WhatsApp.', { duration: 4000 });
      }

    } catch (err: any) {
      console.error('Erro ao registrar pedido:', err);
      const errorMsg = err?.message || 'Erro ao registrar o pedido. Por favor, revise seu carrinho.';
      toast.error(errorMsg);
      // Aborta o fluxo em caso de falha: NÃO abre WhatsApp e NÃO exibe confirmação
      return;
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleOpenPreview = (product: CatalogProduct, trigger?: HTMLElement) => {
    previewTriggerRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    lastUrlMatchedIdRef.current = product.id;
    setSelectedProductPreview(product);
    setPreviewCustomName('');
    const slug = buildProductSlug(product.id, product.name);
    if (slug) {
      const targetPath = storeBasePath ? `${storeBasePath}/${slug}` : `/${slug}`;
      if (location.pathname !== targetPath) {
        navigate(targetPath);
      }
    }
  };

  // ─── Página de Loja Despublicada (Manutenção / Fora do Ar) ───
  if (!storePublished) {
    return (
      <div className={isDarkMode ? 'dark' : 'light'} style={{ '--store-primary': businessInfo.primaryColor || '#613d3e' } as React.CSSProperties}>

        <div
          className={`min-h-[100dvh] flex flex-col items-center justify-center text-catalog-ink-light dark:text-catalog-ink-dark transition-colors duration-500 font-sans
          bg-catalog-drawer-bg dark:bg-catalog-dark-inset-bg
          [background-image:var(--catalog-bg-gradient)]
          dark:[background-image:none]
          relative selection:bg-[var(--store-primary,#613d3e)] selection:text-white px-6`}
        >
          {/* Camada de Gradientes Atmosféricos Fixos */}
          <div className="fixed inset-0 pointer-events-none opacity-80 dark:opacity-40 z-0">
            <div className="absolute top-0 left-0 w-96 sm:w-[500px] h-96 sm:h-[500px] rounded-full bg-catalog-orb-blush dark:bg-catalog-orb-blush-dark blur-3xl -translate-x-1/3 -translate-y-1/3" />
            <div className="absolute top-1/3 right-0 w-80 sm:w-[450px] h-80 sm:h-[450px] rounded-full bg-catalog-orb-lavender dark:bg-catalog-orb-lavender-dark blur-3xl translate-x-1/4" />
            <div className="absolute bottom-10 left-1/4 w-96 sm:w-[500px] h-96 sm:h-[500px] rounded-full bg-catalog-orb-blue dark:bg-catalog-orb-blue-dark blur-3xl" />
          </div>

          <div className="relative z-10 flex flex-col items-center text-center max-w-md space-y-6 animate-in fade-in-50 duration-700">
            {/* Logo da loja */}
            {businessInfo.logo && !logoError && (
              <img
                src={businessInfo.logo}
                alt={businessInfo.name}
                onError={() => setLogoError(true)}
                className="h-20 sm:h-24 w-auto object-contain drop-shadow-md"
              />
            )}


            {/* Ícone de manutenção */}
            <div className="p-4 rounded-2xl bg-amber-500/10 dark:bg-amber-500/20 border border-amber-500/20">
              <ShieldAlert className="size-10 sm:size-12 text-amber-600 dark:text-amber-400" />
            </div>

            {/* Título */}
            <div className="space-y-2">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                {businessInfo.name || 'Loja'}
              </h1>
              <p className="text-base sm:text-lg text-[var(--store-primary,#613d3e)]/80 dark:text-catalog-dusty-rose/80 font-medium">
                Estamos em manutenção
              </p>
            </div>

            {/* Mensagem personalizada ou padrão */}
            <div className="p-5 rounded-2xl bg-white/60 dark:bg-white/5 border border-[var(--store-primary,#613d3e)]/10 dark:border-white/10 backdrop-blur-sm shadow-sm max-w-sm">
              <p className="text-sm sm:text-base text-catalog-ink-light/70 dark:text-catalog-ink-dark/70 leading-relaxed">
                {storeUnpublishMessage || 'Nossa loja está temporariamente fora do ar para atualizações. Voltaremos em breve com novidades! 💕'}
              </p>
            </div>

            {/* Botão de contato via WhatsApp */}
            {businessInfo.whatsapp && (
              <a
                href={`https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp)}?text=${encodeURIComponent('Olá! Vi que a loja está em manutenção. Gostaria de saber quando volta ao ar.')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-green-600 hover:bg-green-700 text-white font-semibold text-sm shadow-md hover:shadow-lg transition-all duration-200"
              >
                <MessageCircle className="size-5" />
                Falar pelo WhatsApp
              </a>
            )}

            {/* Redes sociais */}
            <div className="flex items-center gap-3 pt-2">
              {businessInfo.instagram && (
                <a
                  href={`https://instagram.com/${businessInfo.instagram}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 rounded-xl bg-brand-instagram/10 hover:bg-brand-instagram/20 transition-colors"
                  title="Instagram"
                >
                  <Instagram className="size-5 text-brand-instagram" />
                </a>
              )}
              {sanitizedWebsiteUrl && (
                <a
                  href={sanitizedWebsiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 rounded-xl bg-[var(--store-primary,#613d3e)]/10 hover:bg-[var(--store-primary,#613d3e)]/20 dark:bg-white/10 dark:hover:bg-white/20 transition-colors"
                  title="Website"
                >
                  <Globe className="size-5 text-[var(--store-primary,#613d3e)] dark:text-catalog-dusty-rose" />
                </a>
              )}
            </div>

            {/* Rodapé */}
            <p className="text-[11px] text-catalog-ink-light/40 dark:text-catalog-ink-dark/30 pt-4">
              {businessInfo.footerCopyright || `© ${new Date().getFullYear()} ${businessInfo.name}. Todos os direitos reservados.`}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const titleFontClass = businessInfo.typographyStyle === 'editorial' ? 'font-serif' : 'font-sans';

  const getButtonVars = () => {
    let radius = '0.75rem'; // md default
    switch(businessInfo.buttonRadius) {
      case 'none': radius = '0px'; break;
      case 'sm': radius = '0.375rem'; break;
      case 'md': radius = '0.5rem'; break;
      case 'lg': radius = '1rem'; break;
      case 'full': radius = '9999px'; break;
    }
    
    let bg = 'var(--store-primary, #613d3e)';
    let text = '#ffffff';
    let border = 'transparent';
    
    if (businessInfo.buttonStyle === 'outline') {
      bg = 'transparent';
      text = 'var(--store-primary, #613d3e)';
      border = 'var(--store-primary, #613d3e)';
    } else if (businessInfo.buttonStyle === 'soft') {
      bg = 'color-mix(in srgb, var(--store-primary, #613d3e) 15%, transparent)';
      text = 'var(--store-primary, #613d3e)';
      border = 'transparent';
    }
    
    return {
      '--btn-radius': radius,
      '--btn-bg': bg,
      '--btn-text': text,
      '--btn-border': border,
    };
  };

  const catalogButtonStyle = {
    '--store-primary': businessInfo.primaryColor || '#613d3e',
    ...getButtonVars(),
  } as React.CSSProperties;

  const isBetaStorefront = isBetaDashboardRedesignEnabled();

  return (
    <div className={isDarkMode ? 'dark' : 'light'} style={catalogButtonStyle}>

      {/* 
        Container Principal com Iluminação Atmosférica Radial (Glassmorphism & Depth) ou Papel Clean Solid
      */}
      <div
        className={`min-h-[100dvh] flex flex-col justify-between text-catalog-ink-light dark:text-catalog-ink-dark transition-colors duration-300 font-sans
        ${businessInfo.backgroundStyle === 'solid'
          ? 'bg-stone-50 dark:bg-catalog-dark-inset-bg'
          : 'bg-catalog-drawer-bg dark:bg-catalog-dark-inset-bg [background-image:var(--catalog-bg-gradient)] dark:[background-image:none]'}
        relative selection:bg-[var(--store-primary,#613d3e)] selection:text-white ${featureFlags.enableOnlineOrders !== false && businessInfo.storeMode === 'cart' && totalItemsCount > 0 ? 'pb-24 sm:pb-20' : 'pb-4'}`}
      >
        {/* Camada de Gradientes Atmosféricos Fixos (desativada no modo clean solid) */}
        {businessInfo.backgroundStyle !== 'solid' && (
          <div className="fixed inset-0 pointer-events-none opacity-80 dark:opacity-40 z-0">
            <div className="absolute top-0 left-0 w-96 sm:w-[500px] h-96 sm:h-[500px] rounded-full bg-catalog-orb-blush dark:bg-catalog-orb-blush-dark blur-3xl -translate-x-1/3 -translate-y-1/3" />
            <div className="absolute top-1/3 right-0 w-80 sm:w-[450px] h-80 sm:h-[450px] rounded-full bg-catalog-orb-lavender dark:bg-catalog-orb-lavender-dark blur-3xl translate-x-1/4" />
            <div className="absolute bottom-10 left-1/4 w-96 sm:w-[500px] h-96 sm:h-[500px] rounded-full bg-catalog-orb-blue dark:bg-catalog-orb-blue-dark blur-3xl" />
          </div>
        )}

        {/* Barra de Aviso / Alerta Promocional (se preenchido no painel) */}
        {businessInfo.announcement && (
          <aside aria-label="Aviso do ateliê" className="relative z-20 px-4 py-2 bg-gradient-to-r from-amber-500/20 via-amber-400/25 to-amber-500/20 border-b border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs font-semibold text-center flex items-center justify-center gap-2 backdrop-blur-md">
            <Sparkles size={14} className="shrink-0 text-amber-600 dark:text-amber-400 animate-pulse" />
            <span className="truncate max-w-2xl">{businessInfo.announcement}</span>
          </aside>
        )}

        {/* 1. CABEÇALHO FIXO DA LOJINHA (APENAS A BARRA FIXA COM A IMAGEM) */}
        <header
          className="sticky top-0 z-30 transition-all duration-200 border-b shadow-xs relative overflow-hidden w-full flex items-center justify-center select-none"
          style={{
            backgroundColor: businessInfo.headerBgColor || (isDarkMode ? '#1f191b' : '#ffffff'),
            height:
              businessInfo.headerHeight === 'compact'
                ? '56px'
                : businessInfo.headerHeight === 'large'
                ? '96px'
                : '76px',
            borderColor: isDarkMode ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.08)',
          }}
        >
          {businessInfo.headerBackground && !headerBgError ? (
            <img
              src={businessInfo.headerBackground}
              alt="Barra do ateliê"
              onError={() => setHeaderBgError(true)}
              className="w-full h-full object-cover object-center pointer-events-none"
            />
          ) : businessInfo.logo && !logoError ? (
            <div className="h-full py-2 flex items-center justify-center px-4">
              <img
                src={businessInfo.logo}
                alt={businessInfo.name}
                onError={() => setLogoError(true)}
                className="max-h-full w-auto object-contain drop-shadow-xs"
              />
            </div>
          ) : (
            <div className="flex items-center justify-center px-4">
              <span className={`font-black text-base sm:text-lg tracking-tight ${titleFontClass} ${
                businessInfo.headerTextColor === 'light' ? 'text-white' : 'text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark'
              }`}>
                {businessInfo.name}
              </span>
            </div>
          )}
        </header>

        {/* 2. BARRA DE AÇÕES DA LOJINHA: BUSCA, SACOLA, REDES & TEMA */}
        <section aria-label="Busca e sacola da loja" className="relative z-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4">
          <div
            className={
              isBetaStorefront
                ? 'bg-card/80 backdrop-blur-xl rounded-3xl border border-glass-border p-3 sm:p-4 shadow-[var(--glass-shadow)] flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4'
                : 'bg-white/90 dark:bg-catalog-card-solid/90 backdrop-blur-md rounded-2xl sm:rounded-3xl border border-stone-200/70 dark:border-catalog-dark-border-tint/15 p-3 sm:p-4 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4'
            }
          >
            
            {/* Campo de Busca Principal Amplo */}
            <div className="w-full sm:flex-1 relative">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                aria-label="Buscar produtos na loja"
                placeholder="Buscar produtos, temas, lembranças..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={
                  isBetaStorefront
                    ? 'w-full min-h-[44px] pl-10 pr-9 py-2.5 text-base sm:text-sm rounded-2xl bg-background/70 border border-glass-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition-all'
                    : 'w-full pl-10 pr-9 py-2.5 text-base sm:text-sm rounded-xl sm:rounded-2xl bg-stone-100/90 dark:bg-catalog-dark-inset-bg/90 border border-stone-200/80 dark:border-stone-700 text-catalog-ink-light dark:text-catalog-ink-dark placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary,#613d3e)]/30 dark:focus:ring-catalog-accent-dark/30 transition-all shadow-inner'
                }
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                  title="Limpar busca"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Ações: Instagram, Alternador de Tema e Sacola de Encomendas */}
            <div className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-2 shrink-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                {cleanInstagram && (
                  <a
                    href={`https://instagram.com/${cleanInstagram}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl sm:rounded-2xl text-xs font-medium bg-stone-100/90 dark:bg-catalog-chip-bg/80 hover:bg-stone-200/80 dark:hover:bg-catalog-chip-hover text-stone-700 dark:text-stone-200 border border-stone-200/80 dark:border-catalog-dark-border-tint/20 transition-all shadow-2xs cursor-pointer"
                    title="Instagram do ateliê"
                  >
                    <Instagram size={15} className="text-brand-instagram" />
                    <span className="hidden md:inline text-xs">@{cleanInstagram}</span>
                  </a>
                )}

                {cleanInstagramColab && (
                  <a
                    href={`https://instagram.com/${cleanInstagramColab}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl sm:rounded-2xl text-xs font-medium bg-stone-100/90 dark:bg-catalog-chip-bg/80 hover:bg-stone-200/80 dark:hover:bg-catalog-chip-hover text-stone-700 dark:text-stone-200 border border-stone-200/80 dark:border-catalog-dark-border-tint/20 transition-all shadow-2xs cursor-pointer"
                    title={`Instagram @${cleanInstagramColab}`}
                  >
                    <Instagram size={15} className="text-brand-instagram" />
                    <span className="hidden md:inline text-xs">@{cleanInstagramColab}</span>
                  </a>
                )}

                
                

                {featureFlags.enableDarkMode !== false && (
                <button
                  onClick={toggleTheme}
                  title={isDarkMode ? 'Mudar para Modo Claro' : 'Mudar para Modo Escuro'}
                  className="p-2.5 rounded-xl sm:rounded-2xl bg-stone-100/90 dark:bg-catalog-chip-bg/80 hover:bg-stone-200/80 dark:hover:bg-catalog-chip-hover text-catalog-muted-ink-light dark:text-catalog-chip-ink border border-stone-200/80 dark:border-catalog-dark-border-tint/20 transition-all shadow-2xs cursor-pointer"
                  aria-label="Alternar tema"
                >
                  {isDarkMode ? <Sun size={16} className="text-catalog-sun-icon" /> : <Moon size={16} className="text-[var(--store-primary,#613d3e)]" />}
                </button>
                )}
              </div>

              {/* Botão Principal da Sacola (Apenas exibido no modo 'cart' com pedidos ativos) */}
              {featureFlags.enableOnlineOrders !== false && businessInfo.storeMode === 'cart' && (
              <button
                onClick={() => setIsCartOpen(true)}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl sm:rounded-[var(--btn-radius)] bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark text-white dark:text-catalog-accent-dark-foreground hover:opacity-95 active:scale-98 transition-all shadow-sm font-bold text-xs sm:text-sm cursor-pointer"
                aria-label="Abrir sacola de encomendas"
              >
                <div className="relative">
                  <ShoppingBag size={17} />
                  {totalItemsCount > 0 && (
                    <span className="absolute -top-2 -right-2 size-4.5 bg-amber-400 text-stone-950 text-[10px] font-black rounded-full flex items-center justify-center tabular-nums shadow-xs">
                      {totalItemsCount}
                    </span>
                  )}
                </div>
                <span>{totalItemsCount > 0 ? formatCurrency(subtotal) : 'Sacola'}</span>
                {totalItemsCount > 0 && (
                  <span className="text-[11px] opacity-85 font-normal">({totalItemsCount})</span>
                )}
              </button>
              )}

              {/* Botão de Consulta Direta Geral no WhatsApp (quando em modo direct_inquiry) */}
              {businessInfo.storeMode === 'direct_inquiry' && businessInfo.whatsapp && (
              <a
                href={`https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp)}?text=${encodeURIComponent(
                  generateBespokeConsultationWhatsAppMessage({
                    businessName: businessInfo.name,
                    notes: 'Olá! Gostaria de tirar dúvidas pelo Catálogo Online.',
                  })
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl sm:rounded-2xl bg-catalog-whatsapp-bg hover:bg-catalog-whatsapp-hover text-white transition-all shadow-sm font-bold text-xs sm:text-sm cursor-pointer"
                aria-label="Falar no WhatsApp"
              >
                <MessageCircle size={17} />
                <span>WhatsApp</span>
              </a>
              )}
            </div>

          </div>

          {/* Destaques Comerciais & Condições de Pagamento (PIX, Antecedência, Pedido Mínimo) */}
          {(businessInfo.pixDiscountText || businessInfo.advanceNoticeText || businessInfo.minOrderAmount > 0) && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2.5 text-xs">
              {businessInfo.pixDiscountText && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-semibold shadow-2xs backdrop-blur-xs">
                  <Percent size={11} className="text-emerald-600 dark:text-emerald-400" />
                  <span>{businessInfo.pixDiscountText}</span>
                </span>
              )}
              {businessInfo.advanceNoticeText && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30 font-medium shadow-2xs backdrop-blur-xs">
                  <Clock size={11} className="text-amber-600 dark:text-amber-400" />
                  <span>{businessInfo.advanceNoticeText}</span>
                </span>
              )}
              {businessInfo.minOrderAmount > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 font-medium shadow-2xs backdrop-blur-xs">
                  <ShoppingBag size={11} />
                  <span>Pedido mínimo: {formatCurrency(businessInfo.minOrderAmount)}</span>
                </span>
              )}
            </div>
          )}
        </section>

        {/* Banner de Capa Rotativo / Carrossel Panorâmico (com reserva de altura contra CLS no carregamento frio) */}
        {((businessInfo.banners && businessInfo.banners.length > 0) || Boolean(businessInfo.banner)) ? (
          <div className="w-full relative z-0">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4">
              <BannerCarousel
                banners={
                  businessInfo.banners && businessInfo.banners.length > 0
                    ? businessInfo.banners
                    : [{ id: 'b-default', imageUrl: businessInfo.banner }]
                }
                intervalSeconds={businessInfo.bannerInterval}
                autoPlay={businessInfo.bannerAutoPlay}
                storeName={businessInfo.name}
                aspectRatioClass="aspect-[3/1]"
                fillLetterbox
              />
            </div>
          </div>
        ) : loadingSettings ? (
          <div className="w-full relative z-0" aria-hidden="true">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4">
              <div className="w-full aspect-[3/1] rounded-2xl sm:rounded-3xl bg-muted/60 animate-pulse border border-border/40" />
            </div>
          </div>
        ) : null}

        {/* 2. Conteúdo Principal Responsivo (Desktop até max-w-7xl) */}
        <main className="relative z-10 flex-1">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-6 sm:space-y-8">
            
            {/* Bloco de Apresentação da Loja & Selos de Confiança (Opcional) */}
            {businessInfo.showHero && (
              <section
                className={
                  isBetaStorefront
                    ? 'relative overflow-hidden rounded-3xl bg-card/80 backdrop-blur-xl border border-glass-border p-5 sm:p-7 shadow-[var(--glass-shadow)] space-y-3.5'
                    : 'relative rounded-3xl bg-white/80 dark:bg-catalog-card-solid/85 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 p-5 sm:p-7 shadow-[0_8px_30px_rgb(0_0_0/4%)] dark:shadow-[0_16px_40px_-8px_rgb(0_0_0/50%)] space-y-3.5'
                }
              >
                {isBetaStorefront && (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-20 -right-16 size-56 rounded-full bg-[var(--atmospheric-blush)] blur-3xl"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -bottom-20 left-10 size-48 rounded-full bg-[var(--atmospheric-lavender)] blur-3xl"
                    />
                  </>
                )}
                
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3.5">
                    {businessInfo.logo && !logoError && (
                      <div className="relative h-14 sm:h-16 w-auto min-w-[56px] max-w-[120px] rounded-xl overflow-hidden bg-stone-100/80 dark:bg-catalog-dark-inset-bg/60 p-1 flex items-center justify-center shrink-0 border border-stone-200/60 dark:border-stone-800 shadow-2xs">
                        <img
                          src={businessInfo.logo}
                          alt={businessInfo.name}
                          onError={() => setLogoError(true)}
                          className="max-h-full w-auto object-contain"
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <h2 className="text-xl sm:text-2xl md:text-3xl font-extrabold tracking-tight text-catalog-ink-light dark:text-catalog-ink-dark leading-tight">
                        {businessInfo.name}
                      </h2>
                      {businessInfo.tagline && (
                        <p className="text-sm sm:text-base font-medium text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark leading-snug">
                          {businessInfo.tagline}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Selo & Status de Atendimento */}
                  {(businessInfo.badge || businessInfo.statusText) && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {businessInfo.badge ? (
                        <span className="text-xs font-semibold px-3 py-1 rounded-full bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark">
                          {businessInfo.badge}
                        </span>
                      ) : null}
                      {businessInfo.statusText ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark font-medium bg-stone-100/80 dark:bg-catalog-dark-inset-bg/60 px-3 py-1 rounded-full border border-stone-200/60 dark:border-stone-800">
                          <span className="size-2 rounded-full bg-catalog-whatsapp-bg animate-pulse shrink-0" />
                          {businessInfo.statusText}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>

                {businessInfo.heroDescription ? (
                  <p className="text-xs sm:text-sm text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed max-w-2xl">
                    {businessInfo.heroDescription}
                  </p>
                ) : null}

                {/* Destaques de confiança (Pills informativas) */}
                <div className="pt-1 flex flex-wrap gap-2 text-[11px] text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark font-medium">
                  <span className="inline-flex items-center gap-1 bg-stone-100/80 dark:bg-catalog-dark-inset-bg/60 px-2.5 py-1 rounded-full border border-stone-200/60 dark:border-stone-800">
                    <Sparkle size={12} className="text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark" /> Feito à mão com afeto
                  </span>
                  <span className="inline-flex items-center gap-1 bg-stone-100/80 dark:bg-catalog-dark-inset-bg/60 px-2.5 py-1 rounded-full border border-stone-200/60 dark:border-stone-800">
                    <ShieldCheck size={12} className="text-emerald-600 dark:text-emerald-400" /> Aprovação da arte prévia
                  </span>
                  <span className="inline-flex items-center gap-1 bg-stone-100/80 dark:bg-catalog-dark-inset-bg/60 px-2.5 py-1 rounded-full border border-stone-200/60 dark:border-stone-800">
                    <Truck size={12} className="text-sky-600 dark:text-sky-400" /> Envio seguro para todo Brasil
                  </span>
                </div>

              </section>
            )}

          {/* Barra de Filtros & Navegação de Temas (Configurável: Dropdown / Carrossel / Bottom Sheet) */}
          {businessInfo.categoryFilterStyle === 'carousel' ? (
            /* FORMATO 2: CARROSSEL DE CHIPS HORIZONTAIS COM SELEÇÃO MÚLTIPLA */
            <div className="space-y-3">
              {/* Barra Superior de Contagem e Seletor de Ordenação */}
              <div className="flex items-center justify-between gap-2 text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark pt-1">
                <span className="font-medium">
                  <strong>{filteredProducts.length}</strong> {filteredProducts.length === 1 ? 'criação encontrada' : 'criações encontradas'}
                  {!isAllCategories && (
                    <span className="ml-1 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark font-bold">
                      ({selectedCategories.length} {selectedCategories.length === 1 ? 'tema ativo' : 'temas ativos'})
                    </span>
                  )}
                </span>

                <div className="flex items-center gap-1.5">
                  <ArrowUpDown size={13} className="text-stone-400 dark:text-stone-500" />
                  <label htmlFor="catalog-sort" className="hidden sm:inline text-xs text-stone-500 dark:text-stone-400 font-medium">
                    Ordenar:
                  </label>
                  <Select value={sortBy} onValueChange={(val) => setSortBy(val)}>
                    <SelectTrigger id="catalog-sort" aria-label="Ordenar produtos" className="h-8 text-xs w-[130px] bg-white/90 dark:bg-catalog-dark-inset-bg/90 border-stone-200 dark:border-stone-700">
                      <SelectValue placeholder="Ordenar" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="destaque" className="text-xs">Destaques</SelectItem>
                      <SelectItem value="preco-menor" className="text-xs">Menor preço</SelectItem>
                      <SelectItem value="preco-maior" className="text-xs">Maior preço</SelectItem>
                      <SelectItem value="nome-az" className="text-xs">Nome (A - Z)</SelectItem>
                      <SelectItem value="prazo" className="text-xs">Menor prazo</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Carrossel Horizontal em Linha Única com Contadores */}
              <div className="relative group">
                <div className="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-catalog-drawer-bg dark:from-catalog-dark-inset-bg to-transparent pointer-events-none z-10" />
                <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-1 pt-0.5 no-scrollbar scroll-smooth flex-nowrap -mx-1 px-1">
                  {categories.map((cat) => {
                    const isActive = isCategorySelected(cat);
                    const count = categoryCounts[cat];
                    return (
                      <button
                        key={cat}
                        onClick={() => toggleCategory(cat)}
                        className={`flex-shrink-0 flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all duration-150 cursor-pointer shadow-xs ${
                          isActive
                            ? 'bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark text-white dark:text-catalog-accent-dark-foreground shadow-sm scale-102 ring-2 ring-[var(--store-primary,#613d3e)]/20 dark:ring-catalog-accent-dark/30'
                            : 'bg-white/70 dark:bg-catalog-card-solid/80 border border-stone-200/70 dark:border-catalog-dark-border-tint/15 text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark hover:bg-white dark:hover:bg-catalog-chip-bg'
                        }`}
                      >
                        {cat === 'todos' && <Sparkles size={12} />}
                        <span className="capitalize">{cat === 'todos' ? 'Todos os temas' : cat}</span>
                        {typeof count === 'number' && (
                          <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold tabular-nums ${
                            isActive
                              ? 'bg-white/20 dark:bg-black/20 text-white dark:text-catalog-accent-dark-foreground'
                              : 'bg-stone-200/70 dark:bg-stone-800 text-stone-600 dark:text-stone-300'
                          }`}>
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : businessInfo.categoryFilterStyle === 'bottom_sheet' ? (
            /* FORMATO 3: GAVETA / BOTTOM SHEET (ESTILO APP NATIVO) */
            <div className="space-y-3">
              <div className="min-h-12 py-2 px-3.5 sm:px-4 rounded-2xl bg-white/85 dark:bg-catalog-card-solid/90 backdrop-blur-md border border-stone-200/70 dark:border-catalog-dark-border-tint/15 flex flex-wrap items-center justify-between gap-2.5 text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark shadow-xs">
                
                {/* Lado Esquerdo: Botão Principal de Filtro + Pills Multi-seleção */}
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setIsBottomSheetOpen(true)}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark text-white dark:text-catalog-accent-dark-foreground font-bold text-xs shadow-sm hover:opacity-95 active:scale-95 transition cursor-pointer min-h-[44px]"
                  >
                    <SlidersHorizontal size={14} />
                    <span>Temas &amp; Ocasiões</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/20 dark:bg-black/20 text-[10px] font-black tabular-nums">
                      {isAllCategories ? products.length : `${selectedCategories.length} sel.`}
                    </span>
                  </button>

                  {/* Pills dos temas selecionados */}
                  {!isAllCategories && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {selectedCategories.map((cat) => (
                        <div key={cat} className="flex items-center gap-1.5 bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark px-2.5 py-1 rounded-xl text-xs font-semibold border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/30">
                          <span className="capitalize truncate max-w-[130px] sm:max-w-none">{cat}</span>
                          <button
                            type="button"
                            onClick={() => removeCategory(cat)}
                            className="hover:opacity-75 p-0.5 cursor-pointer ml-0.5"
                            title={`Remover filtro de ${cat}`}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                      {selectedCategories.length > 1 && (
                        <button
                          type="button"
                          onClick={clearCategories}
                          className="text-[11px] text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 underline cursor-pointer px-1"
                        >
                          Limpar todos
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Status da Seleção Atual + Seletor de Ordenação */}
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <ArrowUpDown size={13} className="text-stone-400 dark:text-stone-500" />
                    <label htmlFor="catalog-sort" className="hidden sm:inline text-xs text-stone-500 dark:text-stone-400 font-medium">
                      Ordenar:
                    </label>
                    <Select value={sortBy} onValueChange={(val) => setSortBy(val)}>
                      <SelectTrigger id="catalog-sort" aria-label="Ordenar produtos" className="h-8 text-xs w-[130px] bg-white/90 dark:bg-catalog-dark-inset-bg/90 border-stone-200 dark:border-stone-700">
                        <SelectValue placeholder="Ordenar" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="destaque" className="text-xs">Destaques</SelectItem>
                        <SelectItem value="preco-menor" className="text-xs">Menor preço</SelectItem>
                        <SelectItem value="preco-maior" className="text-xs">Maior preço</SelectItem>
                        <SelectItem value="nome-az" className="text-xs">Nome (A - Z)</SelectItem>
                        <SelectItem value="prazo" className="text-xs">Menor prazo</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* FORMATO 1: DROPDOWN COMPACTO COM METADADOS (CONCEITO 3 - PADRÃO) */
            <div className="relative z-30" ref={categoryDropdownRef}>
              <div className="min-h-12 py-2 px-3.5 sm:px-4 rounded-2xl bg-white/85 dark:bg-catalog-card-solid/90 backdrop-blur-md border border-stone-200/70 dark:border-catalog-dark-border-tint/15 flex flex-wrap items-center justify-between gap-2.5 text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark shadow-xs">
                
                {/* Lado Esquerdo: Metadados com Gatilho Interativo de Dropdown */}
                <div className="flex items-center gap-1.5 flex-wrap font-medium">
                  <span>Mostrando <strong className="text-catalog-ink-light dark:text-catalog-ink-dark font-bold">{filteredProducts.length} {filteredProducts.length === 1 ? 'criação' : 'criações'}</strong> em</span>
                  
                  <button 
                    type="button"
                    onClick={() => setIsCategoryDropdownOpen((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 hover:bg-[var(--store-primary,#613d3e)]/20 dark:hover:bg-catalog-accent-dark/25 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark font-bold text-xs border border-[var(--store-primary,#613d3e)]/25 dark:border-catalog-accent-dark/30 transition active:scale-95 cursor-pointer shadow-2xs"
                    title="Explorar temas e ocasiões do ateliê"
                  >
                    <SlidersHorizontal size={13} className="shrink-0" />
                    <span className="capitalize">
                      {isAllCategories ? 'Temas & Ocasiões' : (selectedCategories.length === 1 ? selectedCategories[0] : `${selectedCategories.length} temas sel.`)}
                    </span>
                    <ChevronDown size={14} className={`shrink-0 transform transition-transform duration-200 ${isCategoryDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {!isAllCategories && (
                    <button
                      type="button"
                      onClick={clearCategories}
                      className="text-[11px] text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 underline cursor-pointer ml-1"
                    >
                      Limpar
                    </button>
                  )}
                </div>

                {/* Lado Direito: Seletor de Ordenação */}
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <ArrowUpDown size={13} className="text-stone-400 dark:text-stone-500" />
                    <label htmlFor="catalog-sort" className="hidden sm:inline text-xs text-stone-500 dark:text-stone-400 font-medium">
                      Ordenar:
                    </label>
                    <Select value={sortBy} onValueChange={(val) => setSortBy(val)}>
                      <SelectTrigger id="catalog-sort" aria-label="Ordenar produtos" className="h-8 text-xs w-[130px] bg-white/90 dark:bg-catalog-dark-inset-bg/90 border-stone-200 dark:border-stone-700">
                        <SelectValue placeholder="Ordenar" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="destaque" className="text-xs">Destaques</SelectItem>
                        <SelectItem value="preco-menor" className="text-xs">Menor preço</SelectItem>
                        <SelectItem value="preco-maior" className="text-xs">Maior preço</SelectItem>
                        <SelectItem value="nome-az" className="text-xs">Nome (A - Z)</SelectItem>
                        <SelectItem value="prazo" className="text-xs">Menor prazo</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>

              {/* FLOATING DROPDOWN POPOVER (Temas & Ocasiões) */}
              {isCategoryDropdownOpen && (
                <div className="absolute left-0 right-0 top-full mt-2 p-4 rounded-2xl bg-catalog-dark-panel/95 dark:bg-catalog-dark-panel-dark/95 backdrop-blur-2xl border border-catalog-panel-accent/40 shadow-2xl z-50 text-white space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                  
                  {/* Cabeçalho do Popover */}
                  <div className="flex items-center justify-between pb-2.5 border-b border-white/10">
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="size-4 text-catalog-panel-accent" />
                      <span className="text-xs font-bold uppercase tracking-wider text-catalog-panel-accent">
                        TEMAS &amp; OCASIÕES DO ATELIÊ
                      </span>
                    </div>
                    
                    <span className="text-[10px] px-2.5 py-0.5 rounded-full border border-catalog-panel-accent/40 text-catalog-panel-accent font-bold bg-catalog-panel-accent/10">
                      {isAllCategories ? `${products.length} Peças` : `${selectedCategories.length} selecionados`}
                    </span>
                  </div>

                  {/* Subtítulo */}
                  <div className="text-[10px] font-bold uppercase tracking-widest text-white/50 pt-1">
                    SELECIONE UM OU MAIS TEMAS
                  </div>

                  {/* Lista de Categorias com Contadores Dinâmicos em Tempo Real */}
                  <div className="space-y-1 max-h-64 overflow-y-auto pr-1 custom-scrollbar">
                    {categories.map((cat) => {
                      const isActive = isCategorySelected(cat);
                      const count = categoryCounts[cat] ?? 0;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => toggleCategory(cat)}
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl transition text-xs font-medium cursor-pointer ${
                            isActive 
                              ? 'bg-catalog-panel-accent/20 text-white border border-catalog-panel-accent/40 shadow-sm'
                              : 'hover:bg-white/5 text-white/70 hover:text-white border border-transparent'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <div className={`size-3.5 rounded border flex items-center justify-center transition-colors ${
                              isActive ? 'bg-catalog-panel-accent border-catalog-panel-accent text-catalog-panel-ink' : 'border-white/30 bg-transparent'
                            }`}>
                              {isActive && <Check className="size-2.5 stroke-[3]" />}
                            </div>
                            <span className="capitalize">{cat === 'todos' ? 'Todos os temas & ocasiões' : cat}</span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <span className={`text-[11px] font-bold ${isActive ? 'text-catalog-panel-accent' : 'text-white/50'}`}>
                              {count}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Rodapé de Ações do Popover */}
                  <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-2">
                    <button 
                      type="button"
                      onClick={() => clearCategories()}
                      className="text-xs text-white/70 hover:text-catalog-panel-accent font-medium transition cursor-pointer"
                    >
                      {isAllCategories ? `Todos (${products.length})` : 'Limpar seleção'}
                    </button>

                    <button 
                      type="button"
                      onClick={() => setIsCategoryDropdownOpen(false)}
                      className="px-4 py-1.5 rounded-xl bg-catalog-panel-accent text-catalog-panel-cta-text hover:bg-catalog-panel-accent-hover font-bold text-xs uppercase tracking-wider transition active:scale-95 cursor-pointer shadow-sm"
                    >
                      CONCLUÍDO ({filteredProducts.length})
                    </button>
                  </div>

                </div>
              )}
            </div>
          )}

          {/* 3. Grid Responsivo de Produtos (Densidade customizável: Compacto ou Editorial) */}
          <div className={
            businessInfo.cardDensity === 'editorial'
              ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 lg:gap-8'
              : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5 lg:gap-6'
          }>
            {catalogLoadError && products.length > 0 && (
              <div className="col-span-full rounded-xl border border-amber-300/70 bg-amber-50/90 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100" role="status">
                Exibindo os produtos carregados anteriormente.
                <button
                  type="button"
                  onClick={() => catalogRetryRef.current?.()}
                  className="ml-2 font-semibold underline underline-offset-2 cursor-pointer"
                >
                  Tentar de novo
                </button>
              </div>
            )}
            {loadingProducts && products.length === 0 ? (
              Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={`skeleton-${i}`}
                  className="flex flex-col h-full rounded-2xl bg-card/70 border border-border/40 overflow-hidden animate-pulse"
                >
                  <div className={`w-full bg-muted/70 ${businessInfo.imageAspect === 'portrait' ? 'aspect-[4/5]' : 'aspect-square'}`} />
                  <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between space-y-2">
                    <div className="space-y-1.5">
                      <div className="h-5 w-20 rounded-md bg-muted/70" />
                      <div className="h-4 w-11/12 rounded bg-muted/80" />
                      <div className="h-3.5 w-2/3 rounded bg-muted/60" />
                    </div>
                    <div className="space-y-1.5 pt-1">
                      <div className="h-4 w-24 rounded-md bg-muted/60" />
                      <div className="hidden sm:block h-5 w-20 rounded bg-muted/70" />
                    </div>
                    <div className="h-9 w-full rounded-[var(--btn-radius)] bg-muted/80 mt-2" />
                  </div>
                </div>
              ))
            ) : (
              displayedProducts.map((prod, index) => (
                <article
                  key={prod.id}
                  className={
                    isBetaStorefront
                      ? 'group flex flex-col h-full rounded-3xl bg-card/80 backdrop-blur-xl border border-glass-border shadow-[var(--glass-shadow)] hover:shadow-xl hover:-translate-y-1 transition-all duration-200 overflow-hidden'
                      : 'group flex flex-col h-full rounded-2xl bg-white/70 dark:bg-catalog-card-solid/85 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-xs hover:shadow-xl hover:-translate-y-1 transition-all duration-200 overflow-hidden'
                  }
                >
                  {/* Imagem do Produto (Proporção customizável: Quadrado 1:1 ou Retrato 4:5 Lookbook) */}
                  <div
                    className={`relative w-full overflow-hidden bg-stone-100 dark:bg-stone-900 cursor-pointer ${
                      businessInfo.imageAspect === 'portrait' ? 'aspect-[4/5]' : 'aspect-square'
                    }`}
                    role="button"
                    tabIndex={0}
                    data-catalog-product-trigger={prod.id}
                    data-catalog-product-trigger-kind="image"
                    aria-label={`Ver detalhes${prod.badge ? ` ${prod.badge}` : ''} ${formatCurrency(prod.price)}: ${prod.name}${prod.images.length > 1 ? `, ${prod.images.length} fotos` : ''}${prod.status === 'paused' ? ', Pausado' : ''}`}
                    aria-disabled={prod.status === 'paused'}
                    onClick={(event) => prod.status !== 'paused' && handleOpenPreview(prod, event.currentTarget)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        if (prod.status !== 'paused') handleOpenPreview(prod, event.currentTarget);
                      }
                    }}
                  >
                    <CatalogProductImage
                      src={prod.imageUrl}
                      alt={prod.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      loading={index === 0 ? 'eager' : 'lazy'}
                      fetchPriority={index === 0 && !((businessInfo.banners && businessInfo.banners.length > 0) || Boolean(businessInfo.banner))
                        ? 'high'
                        : 'auto'}
                    />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                      <span className="bg-white/95 dark:bg-black/90 text-[11px] font-bold px-3 py-1.5 rounded-full flex items-center gap-1.5 shadow-md text-stone-900 dark:text-stone-100">
                        <Eye size={13} /> Ver detalhes
                      </span>
                    </div>

                    {prod.status === 'paused' && (
                      <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px] flex items-center justify-center z-10">
                        <span className="bg-white text-stone-900 font-black px-4 py-1 text-xs uppercase tracking-widest rounded shadow-xl -rotate-12 border-2 border-stone-100">
                          Pausado
                        </span>
                      </div>
                    )}

                    {/* Badge de Destaque / Categoria (se habilitado) */}
                    {prod.badge && (businessInfo.showBadgeBestSeller || businessInfo.showBadgeNew) && (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-[var(--store-primary,#613d3e)]/90 dark:bg-catalog-accent-dark/90 text-white dark:text-catalog-accent-dark-foreground backdrop-blur-xs shadow-xs">
                        {prod.badge}
                      </span>
                    )}

                    {prod.images.length > 1 && (
                      <span
                        className="absolute top-2 right-2 inline-flex min-h-8 items-center gap-1 rounded-full border border-glass-border bg-background/90 px-2.5 text-[10px] font-semibold text-foreground shadow-sm backdrop-blur-sm"
                        aria-hidden="true"
                        title={`${prod.images.length} fotos`}
                      >
                        <Images size={13} aria-hidden="true" />
                        <span>{prod.images.length} fotos</span>
                      </span>
                    )}

                    {/* Preço sobre a imagem em telas pequenas */}
                    <span className="sm:hidden absolute bottom-2 right-2 px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-white/95 dark:bg-catalog-dark-inset-bg/95 text-catalog-ink-light dark:text-catalog-ink-dark backdrop-blur-xs tabular-nums shadow-xs">
                      {formatCurrency(prod.price)}
                    </span>
                  </div>

                  {/* Detalhes do Produto */}
                  <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between space-y-2">
                    <div className="space-y-1.5">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[11px] font-semibold bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/20 w-fit max-w-full">
                        <Tag size={10} className="shrink-0" />
                        <span className="truncate">{prod.category || 'Geral'}</span>
                      </span>
                      <h3 
                        role="button"
                        tabIndex={prod.status === 'paused' ? -1 : 0}
                        data-catalog-product-trigger={prod.id}
                        data-catalog-product-trigger-kind="title"
                        aria-label={`Ver detalhes: ${prod.name}`}
                        className={`text-xs sm:text-sm font-bold text-catalog-ink-light dark:text-catalog-ink-dark line-clamp-2 leading-snug cursor-pointer group-hover:text-[var(--store-primary,#613d3e)] dark:group-hover:text-catalog-accent-dark transition-colors ${titleFontClass}`}
                        onClick={(event) => prod.status !== 'paused' && handleOpenPreview(prod, event.currentTarget)}
                        onKeyDown={(event) => {
                          if (prod.status !== 'paused' && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            handleOpenPreview(prod, event.currentTarget);
                          }
                        }}
                        title={prod.name}
                      >
                        {prod.name}
                      </h3>
                    </div>

                    {/* Prazo de Confecção, Selo Personalizável & Preço Desktop */}
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between gap-1">
                        {businessInfo.showBadgeLeadTime && (
                          <div className="inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-medium text-foreground bg-muted px-2 py-0.5 rounded-md">
                            <Clock size={11} />
                            <span>{prod.leadTimeDays > 0 ? `Até ${prod.leadTimeDays} dias úteis` : 'Pronta entrega'}</span>
                          </div>
                        )}
                        {businessInfo.showBadgeCustomizable && prod.isCustomizable && (
                          <span className="text-[10px] font-semibold text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark inline-flex items-center gap-0.5 ml-auto">
                            <Sparkles size={10} /> Personalizável
                          </span>
                        )}
                      </div>

                      <div className="hidden sm:flex items-baseline justify-between pt-0.5">
                        <span className="text-xs text-stone-400 font-medium">Valor:</span>
                        <span className="text-base font-extrabold text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark tabular-nums">
                          {formatCurrency(prod.price)}
                        </span>
                      </div>
                    </div>

                    {/* Botão de Ação Dinâmico baseado no Store Mode */}
                    {prod.status === 'paused' ? (
                      <button disabled className="w-full mt-2 py-2 sm:py-2.5 px-3 rounded-[var(--btn-radius)] font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 bg-stone-200 dark:bg-stone-800 text-stone-500 cursor-not-allowed">
                        <span>Pausado / Esgotado</span>
                      </button>
                    ) : businessInfo.storeMode === 'cart' && featureFlags.enableOnlineOrders !== false ? (
                      <button
                        data-catalog-product-trigger={prod.id}
                        data-catalog-product-trigger-kind="action"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (prod.isCustomizable) {
                            handleOpenPreview(prod, e.currentTarget);
                          } else {
                            addToCart(prod);
                            setIsCartOpen(true);
                          }
                        }}
                        className="w-full mt-2 py-2 sm:py-2.5 px-3 rounded-[var(--btn-radius)] font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 bg-[var(--btn-bg)] text-[var(--btn-text)] border-2 border-[var(--btn-border)] hover:opacity-95 active:scale-98 transition-all shadow-xs cursor-pointer"
                        title={prod.isCustomizable ? 'Personalizar e adicionar à sacola' : 'Adicionar à sacola de encomendas'}
                        aria-label={`Adicionar à Sacola: ${prod.name}${prod.isCustomizable ? ', personalizar' : ''}`}
                      >
                        <ShoppingBag size={13} className="shrink-0" />
                        <span>Adicionar à Sacola</span>
                      </button>
                    ) : businessInfo.storeMode === 'direct_inquiry' && businessInfo.whatsapp ? (
                      <a
                        href={`https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp)}?text=${encodeURIComponent(
                          generateProductInquiryWhatsAppMessage({
                            businessName: businessInfo.name,
                            productName: prod.name,
                            price: prod.price,
                            category: prod.category,
                            leadTimeDays: prod.leadTimeDays,
                          })
                        )}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="w-full mt-2 py-2 sm:py-2.5 px-3 rounded-[var(--btn-radius)] font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 bg-catalog-whatsapp-bg hover:bg-catalog-whatsapp-hover text-white active:scale-98 transition-all shadow-xs cursor-pointer"
                        title="Pedir direto no WhatsApp"
                      >
                        <MessageCircle size={13} className="shrink-0" />
                        <span>Pedir no WhatsApp</span>
                      </a>
                    ) : (
                      <button
                        data-catalog-product-trigger={prod.id}
                        data-catalog-product-trigger-kind="details"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenPreview(prod, e.currentTarget);
                        }}
                        className="w-full mt-2 py-2 sm:py-2.5 px-3 rounded-[var(--btn-radius)] font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 bg-stone-100 dark:bg-stone-800 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/20 hover:bg-[var(--store-primary,#613d3e)]/10 active:scale-98 transition-all cursor-pointer"
                        title="Ver detalhes do produto"
                      >
                        <Eye size={13} className="shrink-0" />
                        <span>Ver Detalhes</span>
                      </button>
                    )}
                  </div>
                </article>
              ))
            )}
          </div>

          {/* Botão de Paginação / Carregar Mais com Indicador de Progresso */}
          {!loadingProducts && displayedProducts.length < filteredProducts.length && (
            <div className="mt-12 mb-6 flex flex-col items-center justify-center text-center space-y-4 max-w-sm mx-auto px-4">
              <div className="w-full space-y-1.5">
                <div className="flex items-center justify-between text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark font-medium">
                  <span>Mostrando <strong>{displayedProducts.length}</strong> de <strong>{filteredProducts.length}</strong> criações</span>
                  <span className="font-semibold text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark">
                    {Math.round((displayedProducts.length / filteredProducts.length) * 100)}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-stone-200 dark:bg-stone-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark rounded-full transition-all duration-300 ease-out"
                    style={{ width: `${Math.min(100, Math.round((displayedProducts.length / filteredProducts.length) * 100))}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => prev + effectivePageSize)}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-[var(--btn-radius)] bg-[var(--btn-bg)] text-[var(--btn-text)] border border-[var(--btn-border)] text-xs md:text-sm font-bold shadow-md hover:shadow-lg transition-all active:scale-95 cursor-pointer"
                >
                  <Sparkles size={14} className="animate-pulse" />
                  <span>Carregar Mais (+{Math.min(effectivePageSize, filteredProducts.length - displayedProducts.length)})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setVisibleCount(filteredProducts.length)}
                  className="inline-flex items-center justify-center px-4 py-2.5 rounded-full border border-stone-300 dark:border-stone-700 bg-white/80 dark:bg-catalog-card-solid/80 hover:bg-stone-100 dark:hover:bg-stone-800 text-catalog-ink-light dark:text-catalog-ink-dark text-xs md:text-sm font-semibold transition-all active:scale-95 cursor-pointer"
                >
                  Ver Todos ({filteredProducts.length})
                </button>
              </div>
            </div>
          )}

          {/* Indicador de Fim de Catálogo */}
          {!loadingProducts && filteredProducts.length > 0 && displayedProducts.length >= filteredProducts.length && filteredProducts.length > effectivePageSize && (
            <div className="mt-10 mb-6 flex flex-col items-center justify-center text-center py-4 text-xs text-muted-foreground">
              <div className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-stone-100/80 dark:bg-stone-900/60 border border-stone-200 dark:border-stone-800">
                <Check size={13} className="text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark" />
                <span>Você visualizou todas as <strong>{filteredProducts.length}</strong> criações</span>
              </div>
            </div>
          )}

          {/* Feedback de Busca Vazia / Catálogo Vazio */}
          {!loadingProducts && filteredProducts.length === 0 && (
            <div className="text-center py-16 text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark bg-white/40 dark:bg-catalog-card-solid/50 rounded-3xl p-8 border border-white/50 max-w-lg mx-auto">
              <Search size={32} className="mx-auto text-stone-400 mb-2 opacity-50" />
              <p className="text-sm font-semibold">
                {catalogLoadError && products.length === 0
                  ? 'Não foi possível carregar o catálogo agora.'
                  : products.length === 0
                    ? 'Nenhum produto cadastrado no catálogo ainda.'
                    : 'Nenhum produto encontrado para sua busca.'}
              </p>
              <p className="text-xs text-stone-400 mt-1">
                {catalogLoadError && products.length === 0
                  ? 'A conexão pode estar temporariamente limitada.'
                  : products.length === 0
                  ? 'Os produtos marcados como públicos no painel aparecerão aqui.'
                  : 'Tente buscar por outros termos ou selecione "Todos os produtos".'}
              </p>
              {catalogLoadError && products.length === 0 && (
                <button
                  type="button"
                  onClick={() => catalogRetryRef.current?.()}
                  className="mt-4 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--store-primary,#613d3e)] text-white cursor-pointer"
                >
                  Tentar de novo
                </button>
              )}
              {products.length > 0 && (searchQuery || !isAllCategories) && (
                <button
                  onClick={() => { setSearchQuery(''); clearCategories(); }}
                  className="mt-4 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--store-primary,#613d3e)] text-white cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          )}



          {/* SEÇÕES INSTITUCIONAIS MODULARES (Controladas via Toggles & Listas Dinâmicas) */}

          {/* 1. QUEM SOMOS / SOBRE O ATELIÊ */}
          {businessInfo.showAbout && (businessInfo.aboutText || businessInfo.aboutTitle || businessInfo.aboutImageUrl || (businessInfo.aboutPillars && businessInfo.aboutPillars.length > 0)) && (
            <section className="mt-12 p-6 sm:p-10 rounded-3xl bg-white/70 dark:bg-catalog-card-solid/70 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-sm space-y-6 animate-in fade-in duration-300">
              <div className="flex flex-col lg:flex-row items-center gap-8">
                {businessInfo.aboutImageUrl && (
                  <div className="relative w-full lg:w-1/3 aspect-[4/3] sm:aspect-square rounded-2xl overflow-hidden shadow-md border border-stone-200/60 dark:border-stone-800 shrink-0 bg-stone-100 dark:bg-stone-900">
                    <img
                      src={businessInfo.aboutImageUrl}
                      alt={businessInfo.aboutTitle || 'Sobre o Ateliê'}
                      className="size-full object-cover"
                      loading="lazy"
                    />
                  </div>
                )}
                <div className={`space-y-4 ${businessInfo.aboutImageUrl ? 'w-full lg:w-2/3' : 'w-full'}`}>
                  {businessInfo.aboutBadge && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/20">
                      <Heart size={12} className="text-rose-500 fill-rose-500/20" />
                      <span>{businessInfo.aboutBadge}</span>
                    </span>
                  )}
                  {businessInfo.aboutTitle && (
                    <h3 className="text-xl sm:text-2xl font-black text-catalog-ink-light dark:text-catalog-ink-dark tracking-tight leading-tight">
                      {businessInfo.aboutTitle}
                    </h3>
                  )}
                  {businessInfo.aboutText && (
                    <div className="text-xs sm:text-sm text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed whitespace-pre-line">
                      {businessInfo.aboutText}
                    </div>
                  )}

                  {/* Pilares do Ateliê (Dinâmicos) */}
                  {businessInfo.aboutPillars && businessInfo.aboutPillars.length > 0 && (
                    <div className={`grid grid-cols-1 ${businessInfo.aboutPillars.length === 2 ? 'sm:grid-cols-2' : businessInfo.aboutPillars.length >= 3 ? 'sm:grid-cols-3' : ''} gap-3 pt-3`}>
                      {businessInfo.aboutPillars.map((p: InstitutionalPillarItem, idx: number) => (
                        <div key={p.id || idx} className="p-3.5 rounded-2xl bg-stone-50/80 dark:bg-catalog-dark-surface-alt/80 border border-stone-200/60 dark:border-stone-800 space-y-1">
                          <h4 className="text-xs font-bold text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark">
                            {p.title}
                          </h4>
                          {p.text && (
                            <p className="text-[11px] text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-snug">
                              {p.text}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 2. COMO FUNCIONA A ENCOMENDA (PASSO A PASSO DINÂMICO) */}
          {businessInfo.showHowItWorks && (businessInfo.howItWorksTitle || (businessInfo.howItWorksSteps && businessInfo.howItWorksSteps.length > 0)) && (
            <section className="mt-12 p-6 sm:p-10 rounded-3xl bg-white/70 dark:bg-catalog-card-solid/70 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-sm space-y-8 animate-in fade-in duration-300">
              <div className="text-center max-w-xl mx-auto space-y-2">
                {businessInfo.howItWorksBadge && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/20">
                    <Clock size={12} />
                    <span>{businessInfo.howItWorksBadge}</span>
                  </span>
                )}
                {businessInfo.howItWorksTitle && (
                  <h3 className="text-xl sm:text-2xl font-black text-catalog-ink-light dark:text-catalog-ink-dark tracking-tight">
                    {businessInfo.howItWorksTitle}
                  </h3>
                )}
                {businessInfo.howItWorksSubtitle && (
                  <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400">
                    {businessInfo.howItWorksSubtitle}
                  </p>
                )}
              </div>

              {businessInfo.howItWorksSteps && businessInfo.howItWorksSteps.length > 0 && (
                <div className={`grid grid-cols-1 sm:grid-cols-2 ${businessInfo.howItWorksSteps.length >= 4 ? 'lg:grid-cols-4' : businessInfo.howItWorksSteps.length === 3 ? 'lg:grid-cols-3' : ''} gap-4`}>
                  {businessInfo.howItWorksSteps.map((s: InstitutionalStepItem, idx: number) => (
                    <div
                      key={s.id || idx}
                      className="relative p-5 rounded-2xl bg-stone-50/80 dark:bg-catalog-dark-surface-alt/80 border border-stone-200/70 dark:border-stone-800 flex flex-col justify-between space-y-3 hover:border-[var(--store-primary,#613d3e)]/30 transition-all shadow-2xs"
                    >
                      <div className="space-y-2">
                        <div className="size-8 rounded-xl bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark text-white dark:text-catalog-accent-dark-foreground font-black text-sm flex items-center justify-center shadow-xs">
                          {idx + 1}
                        </div>
                        <h4 className="text-xs sm:text-sm font-bold text-catalog-ink-light dark:text-catalog-ink-dark">
                          {s.title}
                        </h4>
                        {s.text && (
                          <p className="text-[11px] sm:text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed">
                            {s.text}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 3. DIFERENCIAIS DA MARCA (DINÂMICOS) */}
          {businessInfo.showFeatures && (businessInfo.featuresTitle || (businessInfo.featureItems && businessInfo.featureItems.length > 0)) && (
            <section className="mt-12 p-6 sm:p-10 rounded-3xl bg-white/70 dark:bg-catalog-card-solid/70 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-sm space-y-8 animate-in fade-in duration-300">
              <div className="text-center max-w-xl mx-auto space-y-2">
                {businessInfo.featuresBadge && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                    <Sparkles size={12} className="text-amber-500" />
                    <span>{businessInfo.featuresBadge}</span>
                  </span>
                )}
                {businessInfo.featuresTitle && (
                  <h3 className="text-xl sm:text-2xl font-black text-catalog-ink-light dark:text-catalog-ink-dark tracking-tight">
                    {businessInfo.featuresTitle}
                  </h3>
                )}
              </div>

              {businessInfo.featureItems && businessInfo.featureItems.length > 0 && (
                <div className={`grid grid-cols-1 sm:grid-cols-2 ${businessInfo.featureItems.length >= 4 ? 'lg:grid-cols-4' : businessInfo.featureItems.length === 3 ? 'lg:grid-cols-3' : ''} gap-4`}>
                  {businessInfo.featureItems.map((f: InstitutionalFeatureItem, idx: number) => {
                    const icons = [Heart, ShieldCheck, Truck, Sparkles];
                    const colors = [
                      'text-rose-500 bg-rose-500/10',
                      'text-emerald-500 bg-emerald-500/10',
                      'text-blue-500 bg-blue-500/10',
                      'text-amber-500 bg-amber-500/10',
                    ];
                    const Icon = icons[idx % icons.length];
                    const color = colors[idx % colors.length];
                    return (
                      <div
                        key={f.id || idx}
                        className="p-5 rounded-2xl bg-stone-50/80 dark:bg-catalog-dark-surface-alt/80 border border-stone-200/70 dark:border-stone-800 space-y-2.5 hover:border-[var(--store-primary,#613d3e)]/30 transition-all shadow-2xs"
                      >
                        <div className={`size-10 rounded-xl ${color} flex items-center justify-center shrink-0`}>
                          <Icon size={18} />
                        </div>
                        <h4 className="text-xs sm:text-sm font-bold text-catalog-ink-light dark:text-catalog-ink-dark">
                          {f.title}
                        </h4>
                        {f.text && (
                          <p className="text-[11px] sm:text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed">
                            {f.text}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 4. PERGUNTAS FREQUENTES (FAQ DINÂMICO) */}
          {businessInfo.showFaq && (businessInfo.faqTitle || (businessInfo.faqItems && businessInfo.faqItems.length > 0)) && (
            <section className="mt-12 p-6 sm:p-10 rounded-3xl bg-white/70 dark:bg-catalog-card-solid/70 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-sm space-y-6 animate-in fade-in duration-300">
              <div className="text-center max-w-xl mx-auto space-y-2">
                {businessInfo.faqBadge && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border border-indigo-500/20">
                    <HelpCircle size={12} className="text-indigo-500" />
                    <span>{businessInfo.faqBadge}</span>
                  </span>
                )}
                {businessInfo.faqTitle && (
                  <h3 className="text-xl sm:text-2xl font-black text-catalog-ink-light dark:text-catalog-ink-dark tracking-tight">
                    {businessInfo.faqTitle}
                  </h3>
                )}
              </div>

              {businessInfo.faqItems && businessInfo.faqItems.length > 0 && (
                <div className="max-w-2xl mx-auto space-y-3">
                  {businessInfo.faqItems.map((faq: InstitutionalFaqItem, idx: number) => {
                    const isOpen = expandedFaq === idx;
                    return (
                      <div
                        key={faq.id || idx}
                        className="rounded-2xl border border-stone-200/70 dark:border-stone-800 bg-stone-50/80 dark:bg-catalog-dark-surface-alt/80 overflow-hidden transition-all shadow-2xs"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedFaq(isOpen ? null : idx)}
                          className="w-full p-4 text-left flex items-center justify-between gap-3 cursor-pointer hover:bg-stone-100/60 dark:hover:bg-stone-800/40 transition-colors"
                        >
                          <span className="text-xs sm:text-sm font-bold text-catalog-ink-light dark:text-catalog-ink-dark">
                            {faq.question}
                          </span>
                          <ChevronDown
                            size={16}
                            className={`text-stone-400 shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark' : ''}`}
                          />
                        </button>
                        {isOpen && (
                          <div className="px-4 pb-4 pt-1 text-xs sm:text-sm text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed border-t border-stone-200/40 dark:border-stone-800/60 animate-in fade-in-50 duration-150 whitespace-pre-line">
                            {faq.answer}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 5. SEÇÕES EXTRAS CUSTOMIZADAS */}
          {businessInfo.customSections && businessInfo.customSections.length > 0 && (
            <div className="space-y-8 mt-12">
              {businessInfo.customSections.map((sec: InstitutionalCustomSection, idx: number) => (
                <section
                  key={sec.id || idx}
                  className="p-6 sm:p-10 rounded-3xl bg-white/70 dark:bg-catalog-card-solid/70 backdrop-blur-md border border-white/60 dark:border-catalog-dark-border-tint/15 shadow-sm space-y-4 animate-in fade-in duration-300"
                >
                  {sec.badge && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark border border-[var(--store-primary,#613d3e)]/20 dark:border-catalog-accent-dark/20">
                      <Sparkles size={12} />
                      <span>{sec.badge}</span>
                    </span>
                  )}
                  {sec.title && (
                    <h3 className="text-xl sm:text-2xl font-black text-catalog-ink-light dark:text-catalog-ink-dark tracking-tight">
                      {sec.title}
                    </h3>
                  )}
                  {sec.content && (
                    <div className="text-xs sm:text-sm text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed whitespace-pre-line">
                      {sec.content}
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}

          {/* Footer Institucional Responsivo com Multi-colunas */}
          <footer className="mt-8 pt-8 pb-6 border-t border-stone-200/60 dark:border-catalog-dark-border-tint/15 text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mb-8 text-center md:text-left">
              {/* Coluna 1: Ateliê & Sobre */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-center md:justify-start gap-2">
                  {businessInfo.logo && !logoError ? (
                    <img
                      src={businessInfo.logo}
                      alt={businessInfo.name}
                      onError={() => setLogoError(true)}
                      className="size-7 rounded-full object-cover border border-white/60"
                    />
                  ) : null}
                  <h4 className="font-bold text-sm text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark">
                    {businessInfo.name}
                  </h4>
                </div>
                {businessInfo.footerText && (
                  <p className="text-xs text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark leading-relaxed max-w-sm mx-auto md:mx-0">
                    {businessInfo.footerText}
                  </p>
                )}
              </div>

              {/* Coluna 2: Atendimento e Redes */}
              <div className="space-y-2">
                <h5 className="font-bold text-stone-900 dark:text-stone-100 uppercase tracking-wider text-[11px]">
                  Canais de Atendimento
                </h5>
                <div className="flex flex-col items-center md:items-start gap-2 pt-1">
                  {businessInfo.whatsapp ? (
                    <button
                      onClick={handleOpenBespokeWhatsApp}
                      className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold hover:underline cursor-pointer"
                    >
                      <MessageCircle size={14} />
                      <span>WhatsApp Oficial: {formatPhoneForDisplay(businessInfo.whatsapp)}</span>
                    </button>
                  ) : null}

                  {/* Redes Sociais em formato horizontal harmônico e elegante */}
                  {(cleanInstagram || cleanInstagramColab || sanitizedWebsiteUrl) && (
                    <div className="flex items-center justify-center md:justify-start gap-2 flex-wrap pt-0.5">
                      {cleanInstagram && (
                        <a
                          href={`https://instagram.com/${cleanInstagram}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-stone-100/90 dark:bg-stone-800/80 hover:bg-stone-200/90 dark:hover:bg-stone-700/80 text-stone-700 dark:text-stone-300 border border-stone-200/70 dark:border-stone-700/60 transition-colors"
                          title={`Instagram @${cleanInstagram}`}
                        >
                          <Instagram size={13} className="text-brand-instagram" />
                          <span>@{cleanInstagram}</span>
                        </a>
                      )}

                      {cleanInstagramColab && (
                        <a
                          href={`https://instagram.com/${cleanInstagramColab}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-stone-100/90 dark:bg-stone-800/80 hover:bg-stone-200/90 dark:hover:bg-stone-700/80 text-stone-700 dark:text-stone-300 border border-stone-200/70 dark:border-stone-700/60 transition-colors"
                          title={`Instagram @${cleanInstagramColab}`}
                        >
                          <Instagram size={13} className="text-brand-instagram" />
                          <span>@{cleanInstagramColab}</span>
                        </a>
                      )}

                      {sanitizedWebsiteUrl && (
                        <a
                          href={sanitizedWebsiteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-stone-100/90 dark:bg-stone-800/80 hover:bg-stone-200/90 dark:hover:bg-stone-700/80 text-stone-700 dark:text-stone-300 border border-stone-200/70 dark:border-stone-700/60 transition-colors"
                          title="Site Oficial"
                        >
                          <Globe size={13} className="text-stone-500" />
                          <span>Site</span>
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Coluna 3: Localização & Prazos */}
              <div className="space-y-2">
                <h5 className="font-bold text-stone-900 dark:text-stone-100 uppercase tracking-wider text-[11px]">
                  Envios & Funcionamento
                </h5>
                {businessInfo.footerLocation && (
                  <p className="flex items-center justify-center md:justify-start gap-1.5">
                    <MapPin size={13} className="text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark shrink-0" />
                    <span>{businessInfo.footerLocation}</span>
                  </p>
                )}
                {businessInfo.footerBusinessHours && (
                  <p className="flex items-center justify-center md:justify-start gap-1.5">
                    <Clock size={13} className="text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark shrink-0" />
                    <span>{businessInfo.footerBusinessHours}</span>
                  </p>
                )}
                {businessInfo.footerNotice && (
                  <p className="text-[10px] text-stone-400 dark:text-stone-500 pt-1 leading-relaxed">
                    {businessInfo.footerNotice}
                  </p>
                )}
              </div>
            </div>

            {/* Copyright */}
            <div className="pt-6 border-t border-stone-200/40 dark:border-stone-800 text-center text-[11px] text-stone-400">
              <p>{businessInfo.footerCopyright || `© ${new Date().getFullYear()} ${businessInfo.name}. Todos os direitos reservados.`}</p>
            </div>
          </footer>

          </div>
        </main>

        {/* 4. Barra Fixa Inferior de Conversão: Adaptativa (Bottom bar no mobile com safe-area / Floating Dock no desktop) */}
        {featureFlags.enableOnlineOrders !== false && totalItemsCount > 0 && !isCartOpen && !selectedProductPreview && (
          <aside
            className={
              isBetaStorefront
                ? 'fixed bottom-0 inset-x-0 sm:bottom-6 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-floating-bar p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-2.5 sm:px-5 bg-card/90 backdrop-blur-2xl border-t sm:border border-glass-border sm:rounded-2xl shadow-[var(--glass-shadow)] animate-in slide-in-from-bottom-4 duration-200'
                : 'fixed bottom-0 inset-x-0 sm:bottom-6 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-floating-bar p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-2.5 sm:px-5 bg-white/95 dark:bg-catalog-dark-inset-bg/95 backdrop-blur-xl border-t sm:border border-stone-200/80 dark:border-catalog-dark-border-tint/20 sm:rounded-2xl shadow-2xl animate-in slide-in-from-bottom-4 duration-200'
            }
          >
            <div className="max-w-md sm:w-[480px] mx-auto flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="relative p-2 rounded-xl bg-[var(--store-primary,#613d3e)]/10 dark:bg-catalog-accent-dark/15 text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark">
                  <ShoppingBag size={18} />
                  <span className="absolute -top-1.5 -right-1.5 size-4.5 bg-amber-400 text-stone-950 text-[10px] font-black rounded-full flex items-center justify-center tabular-nums shadow-xs">
                    {totalItemsCount}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase font-bold text-stone-500 dark:text-stone-400 tracking-wider">
                    {totalItemsCount} {totalItemsCount === 1 ? 'item' : 'itens'} na sacola
                  </span>
                  <span className="text-sm sm:text-base font-extrabold text-[var(--store-primary,#613d3e)] dark:text-catalog-accent-dark tabular-nums">
                    {formatCurrency(subtotal)}
                  </span>
                </div>
              </div>

              <button
                onClick={() => setIsCartOpen(true)}
                className="px-4 py-2.5 rounded-xl bg-[var(--store-primary,#613d3e)] dark:bg-catalog-accent-dark text-white dark:text-catalog-accent-dark-foreground font-bold text-xs flex items-center gap-2 shadow-md hover:opacity-95 active:scale-95 transition-all cursor-pointer"
              >
                <span>Ver Sacola</span>
                <Send size={13} />
              </button>
            </div>
          </aside>
        )}

        {/* GAVETA DESLIZANTE / BOTTOM SHEET DE TEMAS & OCASIÕES (Mobile & Web) */}
        {isBottomSheetOpen && (
          <div className="fixed inset-0 z-modal flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-200">
            {/* Backdrop Escuro com Blur */}
            <div 
              className="fixed inset-0 bg-black/70 backdrop-blur-xs transition-opacity" 
              onClick={() => setIsBottomSheetOpen(false)}
              aria-hidden="true"
            />

            {/* Container da Gaveta (Bottom Sheet no celular com safe-area / Modal elegante centralizado no Desktop) */}
            <div 
              className="relative w-full sm:max-w-lg max-h-[88dvh] sm:max-h-[80vh] rounded-t-3xl sm:rounded-3xl bg-catalog-dark-panel/95 dark:bg-catalog-dark-inset-bg/98 backdrop-blur-2xl border-t sm:border border-catalog-panel-accent/35 shadow-2xl z-10 text-white flex flex-col animate-in slide-in-from-bottom duration-300 overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4"
              role="dialog"
              aria-modal="true"
              aria-label="Filtro de temas e ocasiões"
            >
              {/* Grab handle mobile */}
              <div className="w-12 h-1.5 bg-white/20 rounded-full mx-auto mt-3 mb-1 sm:hidden shrink-0" />

              {/* Cabeçalho da Gaveta */}
              <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="size-4 text-catalog-panel-accent" />
                  <h3 className="text-sm font-bold uppercase tracking-wider text-catalog-panel-accent font-sans">
                    TEMAS &amp; OCASIÕES DO ATELIÊ
                  </h3>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[10px] px-2.5 py-0.5 rounded-full border border-catalog-panel-accent/40 text-catalog-panel-accent font-bold bg-catalog-panel-accent/10">
                    {products.length} {products.length === 1 ? 'Peça' : 'Peças'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsBottomSheetOpen(false)}
                    className="p-1.5 rounded-full hover:bg-white/10 text-white/70 hover:text-white transition cursor-pointer min-w-[36px] min-h-[36px] flex items-center justify-center"
                    aria-label="Fechar gaveta"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Campo de Busca Rápida de Temas dentro da Gaveta */}
              <div className="px-5 pt-3 pb-1 shrink-0">
                <div className="relative">
                  <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
                  <input
                    type="text"
                    placeholder="Buscar tema (ex: Batizado, Safari, Planners)..."
                    value={bottomSheetSearchQuery}
                    onChange={(e) => setBottomSheetSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-8 py-2 text-xs rounded-xl bg-white/10 border border-white/15 text-white placeholder:text-white/40 focus:outline-none focus:ring-1 focus:ring-catalog-panel-accent transition"
                  />
                  {bottomSheetSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setBottomSheetSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-white/40 hover:text-white cursor-pointer"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>

              {/* Lista de Opções Rolável com Altura Mínima de Toque >= 44px */}
              <div className="p-5 overflow-y-auto max-h-[50dvh] space-y-1.5 custom-scrollbar flex-1">
                {filteredCategoriesForSheet.map((cat) => {
                  const isActive = isCategorySelected(cat);
                  const count = categoryCounts[cat] ?? 0;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => toggleCategory(cat)}
                      className={`w-full flex items-center justify-between p-3 rounded-2xl transition text-xs font-medium cursor-pointer min-h-[48px] ${
                        isActive 
                          ? 'bg-catalog-panel-accent/20 text-white border border-catalog-panel-accent/40 shadow-sm'
                          : 'hover:bg-white/5 text-white/70 hover:text-white border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`size-4.5 rounded-lg border flex items-center justify-center transition-colors ${
                          isActive 
                            ? 'bg-catalog-panel-accent border-catalog-panel-accent text-catalog-panel-ink' 
                            : 'border-white/30 bg-transparent'
                        }`}>
                          {isActive && <Check className="size-3.5 stroke-[3]" />}
                        </div>
                        <span className="capitalize font-semibold">{cat === 'todos' ? 'Todos os temas & ocasiões' : cat}</span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${isActive ? 'bg-catalog-panel-accent text-catalog-panel-ink' : 'bg-white/10 text-white/60'}`}>
                          {count}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {filteredCategoriesForSheet.length === 0 && (
                  <div className="py-8 text-center text-white/50 text-xs">
                    Nenhum tema encontrado para "{bottomSheetSearchQuery}".
                  </div>
                )}
              </div>

              {/* Rodapé da Gaveta */}
              <div className="p-4 border-t border-white/10 bg-white/5 flex items-center justify-between gap-3 shrink-0">
                <button
                  type="button"
                  onClick={clearCategories}
                  className="text-xs text-white/70 hover:text-catalog-panel-accent font-medium transition cursor-pointer px-2 py-1.5"
                >
                  {isAllCategories ? `Todos (${products.length})` : 'Limpar seleção'}
                </button>

                <button
                  type="button"
                  onClick={() => setIsBottomSheetOpen(false)}
                  className="px-5 py-2.5 rounded-xl bg-catalog-panel-accent hover:bg-catalog-panel-accent-hover text-catalog-panel-ink font-bold text-xs uppercase tracking-wider transition active:scale-95 cursor-pointer shadow-md min-h-[44px] flex items-center justify-center"
                >
                  APLICAR ({filteredProducts.length})
                </button>
              </div>

            </div>
          </div>
        )}

        {/* 5. Modal Responsivo de Prévia / Personalização */}
        {selectedProductPreview && <Suspense fallback={null}><CatalogProductPreviewModal
          product={selectedProductPreview}
          onClose={handleClosePreview}
          previewCustomName={previewCustomName}
          setPreviewCustomName={setPreviewCustomName}
          businessInfo={businessInfo}
          enableOnlineOrders={featureFlags.enableOnlineOrders !== false}
          buttonStyle={catalogButtonStyle}
          manageHistory={false}
          returnFocusTo={previewTriggerRef.current}
          onAddToCart={(prod, customName) => {
            addToCart(prod, customName);
            handleClosePreview();
            setIsCartOpen(true);
          }}
        /></Suspense>}

        {/* 6. Gaveta Lateral / Slide-over Drawer da Sacola de Pedidos */}
        {featureFlags.enableOnlineOrders !== false && isCartOpen && (
          <Suspense fallback={null}>
          <CatalogCartDrawer
            isOpen={isCartOpen}
            onClose={() => setIsCartOpen(false)}
            cart={cart}
            onUpdateQuantity={updateQuantity}
            onRemoveItem={removeFromCart}
            onClearCart={() => {
              setCart([]);
              setCustomerNotes('');
              try { sessionStorage.removeItem('luisices_catalog_checkout_attempt'); } catch {}
            }}
            onUpdateCustomName={(id, val) => {
              setCart((prev) =>
                prev.map((ci) => (ci.id === id ? { ...ci, customName: val } : ci))
              );
            }}
            customerNotes={customerNotes}
            onUpdateCustomerNotes={setCustomerNotes}
            businessInfo={businessInfo}
            subtotal={subtotal}
            submittingOrder={submittingOrder}
            onSendToWhatsApp={handleSendToWhatsApp}
          />
          </Suspense>
        )}

        {/* 7. Modal de Confirmação de Pedido Enviado */}
        {submittedOrderInfo && <Suspense fallback={null}><CatalogOrderSuccessModal
          orderInfo={submittedOrderInfo}
          onClose={() => setSubmittedOrderInfo(null)}
          onClearAndFinish={() => {
            setCart([]);
            setCustomerNotes('');
            setIsCartOpen(false);
            setSubmittedOrderInfo(null);
            try { sessionStorage.removeItem('luisices_catalog_checkout_attempt'); } catch {}
            try { sessionStorage.removeItem('luisices_catalog_customer_notes'); } catch {}
          }}
        /></Suspense>}

        {/* 8. Botão Flutuante do WhatsApp */}
        {!isCartOpen && <CatalogFloatingWhatsApp
          businessInfo={businessInfo}
          cartBarVisible={featureFlags.enableOnlineOrders !== false && totalItemsCount > 0 && !selectedProductPreview}
        />}
      </div>
    </div>
  );
}

export default PublicCatalog;
