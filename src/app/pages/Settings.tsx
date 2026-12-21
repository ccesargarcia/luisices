import { useState, useEffect } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router';
import { useAuth } from '../../contexts/AuthContext';
import { useUserSettings } from '../../hooks/useUserSettings';
import {
  Loader2,
  Building2,
  SlidersHorizontal,
  Palette,
  Sparkles,
  ShieldAlert,
  Store,
  ExternalLink,
  ShieldCheck,
  Users,
  Code2,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { applyColorTheme, type ColorThemeKey } from '../utils/colorThemes';
import { DEFAULT_DASHBOARD_CARDS } from '../utils/dashboardCards';
import { CustomerTiersSettings, DEFAULT_CUSTOMER_TIERS } from '../utils/customerMetrics';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../components/ui/card';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';

import { AvatarLogoSection } from '../components/settings/AvatarLogoSection';
import { BusinessInfoSection, type BusinessInfo } from '../components/settings/BusinessInfoSection';
import { OperationsSection } from '../components/settings/OperationsSection';
import { AppearanceSection } from '../components/settings/AppearanceSection';
import { DashboardPrefsSection } from '../components/settings/DashboardPrefsSection';
import { NavigationOrderSection, DEFAULT_NAV_ORDER } from '../components/settings/NavigationOrderSection';
import { CardDensitySection } from '../components/settings/CardDensitySection';
import { HeaderFooterCustomizationSection } from '../components/settings/HeaderFooterCustomizationSection';
import { WhatsAppTemplateSection } from '../components/settings/WhatsAppTemplateSection';
import { DEFAULT_ORDER_WHATSAPP_TEMPLATE } from '../utils/whatsapp';
import { ORDER_NOTICE_DEFINITIONS } from '../utils/whatsappNotices';
import { OrderTrackingTemplateSection } from '../components/settings/OrderTrackingTemplateSection';
import { AlexaSettingsSection } from '../components/settings/AlexaSettingsSection';
import { McpSettingsSection } from '../components/settings/McpSettingsSection';
import { SuperfreteSettingsSection } from '../components/settings/SuperfreteSettingsSection';
import { BackendRoutingSettingsSection } from '../components/settings/BackendRoutingSettingsSection';
import { DangerZoneSection } from '../components/settings/DangerZoneSection';
import { SessionSecuritySection } from '../components/settings/SessionSecuritySection';
import type { UserSettings } from '../../services/firebaseSettingsService';
import { DEFAULT_SESSION_IDLE_TIMEOUT_MINUTES, normalizeSessionIdleTimeout } from '../../services/sessionInactivityService';
import { isSuperfreteDevEnvironment } from '../../lib/firebase';
import { isProductionAppHost } from '../utils/betaHost';

export function Settings() {
  const navigate = useNavigate();
  const { user, userProfile, isAdmin } = useAuth();
  const { theme, setTheme } = useTheme();
  const {
    settings,
    loading,
    updateSettings,
    uploadAvatar,
    uploadLogo,
    uploadOrderTrackingLogo,
    uploadBanner,
    removeAvatar,
    removeLogo,
    removeBanner,
    resetToDefaults,
  } = useUserSettings();

  const [searchParams, setSearchParams] = useSearchParams();
  const validTabs = ['empresa', 'operacao', 'aparencia', 'integracoes', 'avancado'] as const;
  type TabType = typeof validTabs[number];

  const tabParam = searchParams.get('tab') as TabType;
  const initialTab: TabType = validTabs.includes(tabParam) ? tabParam : 'empresa';

  const [activeTab, setActiveTab] = useState<TabType>(initialTab);

  const handleTabChange = (val: string) => {
    const nextTab = val as TabType;
    setActiveTab(nextTab);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', nextTab);
      return next;
    }, { replace: true });
  };

  useEffect(() => {
    const currentTabParam = searchParams.get('tab') as TabType;
    if (currentTabParam && validTabs.includes(currentTabParam) && currentTabParam !== activeTab) {
      setActiveTab(currentTabParam);
    }
  }, [searchParams]);

  const [uploading, setUploading] = useState<'avatar' | 'logo' | 'banner' | null>(null);
  const [savingBusinessInfo, setSavingBusinessInfo] = useState(false);
  const [savingPersonalization, setSavingPersonalization] = useState(false);
  const [savingDashboardPrefs, setSavingDashboardPrefs] = useState(false);
  const [selectedColorTheme, setSelectedColorTheme] = useState<ColorThemeKey>('default');
  const [selectedCards, setSelectedCards] = useState<string[]>(DEFAULT_DASHBOARD_CARDS);
  const [defaultReportPeriod, setDefaultReportPeriod] = useState<'week' | 'month' | 'quarter' | 'year'>('month');
  const [compactCards, setCompactCards] = useState(false);
  const [savingDisplayPrefs, setSavingDisplayPrefs] = useState(false);
  const [savingOperations, setSavingOperations] = useState(false);
  const [deliveryAlertDays, setDeliveryAlertDays] = useState(3);
  const [defaultDeliveryDays, setDefaultDeliveryDays] = useState(0);
  const [defaultPaymentMethod, setDefaultPaymentMethod] = useState('');
  const [autoArchiveCompletedOrders, setAutoArchiveCompletedOrders] = useState(false);
  const [autoArchiveDays, setAutoArchiveDays] = useState(30);
  const [customerTiers, setCustomerTiers] = useState<CustomerTiersSettings>(DEFAULT_CUSTOMER_TIERS);
  const [customColorHex, setCustomColorHex] = useState('#7c3aed');

  // Personalização de Cabeçalho & Rodapé
  const [headerSticky, setHeaderSticky] = useState(true);
  const [headerLogoStyle, setHeaderLogoStyle] = useState<'full' | 'icon' | 'hidden'>('full');
  const [headerShowTagline, setHeaderShowTagline] = useState(true);
  const [headerShowQuickNew, setHeaderShowQuickNew] = useState(true);
  const [headerShowAiCopilot, setHeaderShowAiCopilot] = useState(true);
  const [headerShowCatalogLink, setHeaderShowCatalogLink] = useState(true);
  const [headerShowQuickSearch, setHeaderShowQuickSearch] = useState(true);
  const [headerShowHelpCenter, setHeaderShowHelpCenter] = useState(true);
  const [headerStyle, setHeaderStyle] = useState<'blur' | 'solid' | 'bordered'>('blur');
  const [headerVariant, setHeaderVariant] = useState<'floating' | 'slim' | 'dual'>('floating');

  const [footerMode, setFooterMode] = useState<'compact' | 'complete' | 'hidden'>('compact');
  const [footerShowSocialLinks, setFooterShowSocialLinks] = useState(true);
  const [footerShowContactInfo, setFooterShowContactInfo] = useState(true);
  const [footerShowVersion, setFooterShowVersion] = useState(true);
  const [footerShowScrollToTop, setFooterShowScrollToTop] = useState(true);
  const [savingHeaderFooter, setSavingHeaderFooter] = useState(false);

  const [navOrder, setNavOrder] = useState<string[]>(DEFAULT_NAV_ORDER);
  const [savingNavOrder, setSavingNavOrder] = useState(false);
  const [whatsappGreeting, setWhatsappGreeting] = useState('');
  const [whatsappSignature, setWhatsappSignature] = useState('');
  const [whatsappOrderTemplate, setWhatsappOrderTemplate] = useState(DEFAULT_ORDER_WHATSAPP_TEMPLATE);
  const [whatsappNoticeReadyTemplate, setWhatsappNoticeReadyTemplate] = useState(ORDER_NOTICE_DEFINITIONS['order-ready'].defaultTemplate);
  const [whatsappNoticePickupTemplate, setWhatsappNoticePickupTemplate] = useState(ORDER_NOTICE_DEFINITIONS['pickup-reminder'].defaultTemplate);
  const [whatsappNoticePaymentTemplate, setWhatsappNoticePaymentTemplate] = useState(ORDER_NOTICE_DEFINITIONS['payment-received'].defaultTemplate);
  const [whatsappOrderAction, setWhatsappOrderAction] = useState<'message' | 'illustrated_note'>('message');
  const [pixKey, setPixKey] = useState('');
  const [savingWhatsappTemplate, setSavingWhatsappTemplate] = useState(false);
  const [savingSuperfrete, setSavingSuperfrete] = useState(false);
  const [sessionIdleTimeoutMinutes, setSessionIdleTimeoutMinutes] = useState<0 | 15 | 30 | 60>(DEFAULT_SESSION_IDLE_TIMEOUT_MINUTES);
  const [savingSessionIdleTimeout, setSavingSessionIdleTimeout] = useState(false);
  const [businessInfo, setBusinessInfo] = useState<BusinessInfo>({
    businessName: settings?.businessName || '',
    businessPhone: settings?.businessPhone || '',
    businessEmail: settings?.businessEmail || '',
    businessAddress: settings?.businessAddress || '',
    businessDistrict: settings?.businessDistrict || '',
    businessNumber: settings?.businessNumber || '',
    businessComplement: settings?.businessComplement || '',
    businessZipCode: settings?.businessZipCode || '',
    businessCity: settings?.businessCity || '',
    businessState: settings?.businessState || '',
    businessTagline: settings?.businessTagline || '',
    instagramUrl: settings?.instagramUrl || '',
    websiteUrl: settings?.websiteUrl || '',
    whatsappPhone: settings?.whatsappPhone || '',
  });

  // Atualizar business info quando settings carregar
  useEffect(() => {
    if (settings) {
      setSessionIdleTimeoutMinutes(normalizeSessionIdleTimeout(settings.sessionIdleTimeoutMinutes));
      setBusinessInfo({
        businessName: settings.businessName || '',
        businessPhone: settings.businessPhone || '',
        businessEmail: settings.businessEmail || '',
        businessAddress: settings.businessAddress || '',
        businessDistrict: settings.businessDistrict || '',
        businessNumber: settings.businessNumber || '',
        businessComplement: settings.businessComplement || '',
        businessZipCode: settings.businessZipCode || '',
        businessCity: settings.businessCity || '',
        businessState: settings.businessState || '',
        businessTagline: settings.businessTagline || '',
        instagramUrl: settings.instagramUrl || '',
        websiteUrl: settings.websiteUrl || '',
        whatsappPhone: settings.whatsappPhone || '',
      });
      setSelectedColorTheme((settings.colorTheme as ColorThemeKey) || 'default');
      setSelectedCards(settings.dashboardCards ?? DEFAULT_DASHBOARD_CARDS);
      setDefaultReportPeriod(settings.defaultReportPeriod ?? 'month');
      setCompactCards(settings.compactCards ?? false);
      const savedOrder =
        settings.navOrder && settings.navOrder.length > 0 ? settings.navOrder : DEFAULT_NAV_ORDER;
      const allHrefs = DEFAULT_NAV_ORDER;
      const merged = [
        ...savedOrder.filter((h) => allHrefs.includes(h)),
        ...allHrefs.filter((h) => !savedOrder.includes(h)),
      ];
      setNavOrder(merged);
      setWhatsappGreeting(settings.whatsappGreeting ?? '');
      setWhatsappSignature(settings.whatsappSignature ?? '');
      setWhatsappOrderTemplate(settings.whatsappOrderTemplate ?? DEFAULT_ORDER_WHATSAPP_TEMPLATE);
      setWhatsappNoticeReadyTemplate(settings.whatsappNoticeReadyTemplate ?? ORDER_NOTICE_DEFINITIONS['order-ready'].defaultTemplate);
      setWhatsappNoticePickupTemplate(settings.whatsappNoticePickupTemplate ?? ORDER_NOTICE_DEFINITIONS['pickup-reminder'].defaultTemplate);
      setWhatsappNoticePaymentTemplate(settings.whatsappNoticePaymentTemplate ?? ORDER_NOTICE_DEFINITIONS['payment-received'].defaultTemplate);
      setWhatsappOrderAction(settings.whatsappOrderAction ?? 'message');
      setPixKey(settings.pixKey ?? '');
      setDeliveryAlertDays(settings.deliveryAlertDays ?? 3);
      setDefaultDeliveryDays(settings.defaultDeliveryDays ?? 0);
      setDefaultPaymentMethod(settings.defaultPaymentMethod ?? '');
      setAutoArchiveCompletedOrders(settings.autoArchiveCompletedOrders ?? false);
      setAutoArchiveDays(settings.autoArchiveDays ?? 30);
      setCustomerTiers(settings.customerTiers ?? DEFAULT_CUSTOMER_TIERS);
      setCustomColorHex(settings.customColorHex ?? '#7c3aed');

      // Cabeçalho & Rodapé
      setHeaderSticky(settings.headerSticky ?? true);
      setHeaderLogoStyle(settings.headerLogoStyle ?? 'full');
      setHeaderShowTagline(settings.headerShowTagline ?? true);
      setHeaderShowQuickNew(settings.headerShowQuickNew ?? true);
      setHeaderShowAiCopilot(settings.headerShowAiCopilot ?? true);
      setHeaderShowCatalogLink(settings.headerShowCatalogLink ?? true);
      setHeaderShowQuickSearch(settings.headerShowQuickSearch ?? true);
      setHeaderShowHelpCenter(settings.headerShowHelpCenter ?? true);
      setHeaderStyle(settings.headerStyle ?? 'blur');
      setHeaderVariant(settings.headerVariant ?? 'floating');

      setFooterMode(settings.footerMode ?? 'compact');
      setFooterShowSocialLinks(settings.footerShowSocialLinks ?? true);
      setFooterShowContactInfo(settings.footerShowContactInfo ?? true);
      setFooterShowVersion(settings.footerShowVersion ?? true);
      setFooterShowScrollToTop(settings.footerShowScrollToTop ?? true);
    }
  }, [settings]);

  const handleImageUpload = async (file: File, type: 'avatar' | 'logo' | 'banner') => {
    setUploading(type);
    try {
      if (type === 'avatar') {
        await uploadAvatar(file);
      } else if (type === 'logo') {
        await uploadLogo(file);
      } else {
        await uploadBanner(file);
      }
      toast.success(
        `${type === 'avatar' ? 'Avatar' : type === 'logo' ? 'Logo' : 'Banner'} atualizado com sucesso!`
      );
    } catch (error) {
      console.error('Erro no upload:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao fazer upload da imagem');
    } finally {
      setUploading(null);
    }
  };

  const handleImageRemove = async (type: 'avatar' | 'logo' | 'banner') => {
    if (
      !confirm(
        `Deseja realmente remover ${type === 'avatar' ? 'o avatar' : type === 'logo' ? 'o logo' : 'o banner'}?`
      )
    ) {
      return;
    }

    setUploading(type);
    try {
      if (type === 'avatar') {
        await removeAvatar();
      } else if (type === 'logo') {
        await removeLogo();
      } else {
        await removeBanner();
      }
      toast.success(
        `${type === 'avatar' ? 'Avatar' : type === 'logo' ? 'Logo' : 'Banner'} removido com sucesso!`
      );
    } catch (error) {
      console.error('Erro ao remover:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao remover imagem');
    } finally {
      setUploading(null);
    }
  };

  const handleBusinessInfoSave = async () => {
    setSavingBusinessInfo(true);
    try {
      await updateSettings(businessInfo);
      toast.success('Informações da empresa salvas com sucesso!');
    } catch (error) {
      console.error('Erro ao salvar:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao atualizar informações');
    } finally {
      setSavingBusinessInfo(false);
    }
  };

  const handleDashboardPrefsSave = async () => {
    setSavingDashboardPrefs(true);
    try {
      await updateSettings({ dashboardCards: selectedCards, defaultReportPeriod });
      toast.success('Preferências do dashboard salvas!');
    } catch {
      toast.error('Erro ao salvar preferências');
    } finally {
      setSavingDashboardPrefs(false);
    }
  };

  const handlePersonalizationSave = async () => {
    setSavingPersonalization(true);
    try {
      await updateSettings({
        colorTheme: selectedColorTheme,
        themeMode: theme,
        ...(selectedColorTheme === 'custom' ? { customColorHex } : {}),
      });
      applyColorTheme(
        selectedColorTheme,
        selectedColorTheme === 'custom' ? customColorHex : undefined
      );
      toast.success('Aparência e tema salvos com sucesso!');
    } catch (error) {
      toast.error('Erro ao salvar personalização');
    } finally {
      setSavingPersonalization(false);
    }
  };

  const handleOperationsSave = async () => {
    setSavingOperations(true);
    try {
      await updateSettings({
        deliveryAlertDays,
        defaultDeliveryDays,
        defaultPaymentMethod: defaultPaymentMethod || undefined,
        autoArchiveCompletedOrders,
        autoArchiveDays,
        customerTiers,
      });
      toast.success('Preferências de operação salvas!');
    } catch {
      toast.error('Erro ao salvar preferências');
    } finally {
      setSavingOperations(false);
    }
  };

  const handleNavOrderSave = async (order: string[]) => {
    setSavingNavOrder(true);
    try {
      await updateSettings({ navOrder: order });
      toast.success('Ordem de navegação salva!');
    } catch {
      toast.error('Erro ao salvar ordem de navegação');
    } finally {
      setSavingNavOrder(false);
    }
  };

  const handleDensitySave = async (compact: boolean) => {
    setSavingDisplayPrefs(true);
    try {
      await updateSettings({ compactCards: compact });
      toast.success('Preferência de densidade salva!');
    } catch {
      toast.error('Erro ao salvar preferência');
    } finally {
      setSavingDisplayPrefs(false);
    }
  };

  const handleWhatsappSave = async () => {
    setSavingWhatsappTemplate(true);
    try {
      await updateSettings({ whatsappGreeting, whatsappSignature, whatsappOrderTemplate, whatsappOrderAction, whatsappNoticeReadyTemplate, whatsappNoticePickupTemplate, whatsappNoticePaymentTemplate, pixKey: pixKey.trim() });
      toast.success('Template do WhatsApp salvo!');
    } catch {
      toast.error('Erro ao salvar template');
    } finally {
      setSavingWhatsappTemplate(false);
    }
  };

  const handleHeaderFooterSave = async () => {
    setSavingHeaderFooter(true);
    try {
      await updateSettings({
        headerSticky,
        headerLogoStyle,
        headerShowTagline,
        headerShowQuickNew,
        headerShowAiCopilot,
        headerShowCatalogLink,
        headerShowQuickSearch,
        headerShowHelpCenter,
        headerStyle,
        headerVariant,
        footerMode,
        footerShowSocialLinks,
        footerShowContactInfo,
        footerShowVersion,
        footerShowScrollToTop,
      });
      toast.success('Preferências de cabeçalho e rodapé salvas com sucesso!');
    } catch (error) {
      toast.error('Erro ao salvar preferências de cabeçalho e rodapé');
    } finally {
      setSavingHeaderFooter(false);
    }
  };

  const handleSuperfreteSave = async (superfreteData: Partial<UserSettings>) => {
    setSavingSuperfrete(true);
    try {
      await updateSettings(superfreteData);
      toast.success('Configurações da SuperFrete salvas com sucesso!');
    } catch (error) {
      console.error('Erro ao salvar SuperFrete:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao salvar configurações da SuperFrete');
    } finally {
      setSavingSuperfrete(false);
    }
  };

  const handleSessionIdleTimeoutSave = async () => {
    setSavingSessionIdleTimeout(true);
    try {
      await updateSettings({ sessionIdleTimeoutMinutes });
      toast.success(sessionIdleTimeoutMinutes === 0
        ? 'Encerramento por inatividade desativado.'
        : 'Prazo de inatividade salvo com sucesso.');
    } catch (error) {
      console.error('Erro ao salvar preferência de sessão:', error);
      toast.error('Não foi possível salvar a preferência de sessão.');
    } finally {
      setSavingSessionIdleTimeout(false);
    }
  };

  const handleReset = async () => {
    if (!confirm('Deseja realmente restaurar todas as personalizações padrão?')) return;

    try {
      await resetToDefaults();
      setTheme('system');
      setSelectedColorTheme('default');
      applyColorTheme('default');
      setBusinessInfo({
        businessName: '',
        businessPhone: '',
        businessEmail: '',
        businessAddress: '',
        businessDistrict: '',
        businessNumber: '',
        businessComplement: '',
        businessZipCode: '',
        businessCity: '',
        businessState: '',
        businessTagline: '',
        instagramUrl: '',
        websiteUrl: '',
        whatsappPhone: '',
      });
      toast.success('Configurações resetadas com sucesso!');
    } catch (error) {
      toast.error('Não foi possível restaurar as configurações padrão.');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[500px]">
        <Loader2 className="size-8 animate-spin text-primary" />
      </div>
    );
  }

  const userInitials =
    user?.displayName
      ?.split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase() || user?.email?.[0].toUpperCase() || '?';

  const isDevEnvironment = import.meta.env.VITE_FIREBASE_PROJECT_ID?.endsWith('-dev') ?? false;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border/60 pb-5">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Configurações</h1>
            {isDevEnvironment && (
              <Badge
                variant="outline"
                className="bg-yellow-500/10 text-yellow-600 border-yellow-400 font-mono text-xs"
              >
                🚧 DEV
              </Badge>
            )}
          </div>
          <p className="text-muted-foreground mt-1 text-sm sm:text-base">
            Gerencie identidade visual, operação, integrações e dados do ateliê
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate('/api-docs')}
            className="gap-1.5 text-xs h-8 sm:h-9 shadow-2xs hover:bg-muted/80"
            title="Abrir documentação interativa da API (Swagger UI)"
          >
            <Code2 className="size-3.5 sm:size-4 text-primary" />
            <span>Documentação da API (Swagger)</span>
            <ExternalLink className="size-3 text-muted-foreground ml-0.5" />
          </Button>
        </div>
      </div>

      {/* Navegação por Menu Suspenso (Mobile) e Abas (Desktop) */}
      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="space-y-6"
      >
        {/* Menu Suspenso Mobile */}
        <div className="sm:hidden w-full">
          <Select value={activeTab} onValueChange={handleTabChange}>
            <SelectTrigger className="w-full text-xs font-semibold h-10 bg-card border-border/80 shadow-2xs">
              <SelectValue placeholder="Selecione a seção de configurações" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="empresa" className="text-xs font-medium cursor-pointer">
                <div className="flex items-center gap-2">
                  <Building2 className="size-3.5 text-primary shrink-0" />
                  <span>Empresa & Perfil</span>
                </div>
              </SelectItem>
              <SelectItem value="operacao" className="text-xs font-medium cursor-pointer">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="size-3.5 text-primary shrink-0" />
                  <span>Rotina & Prazos</span>
                </div>
              </SelectItem>
              <SelectItem value="aparencia" className="text-xs font-medium cursor-pointer">
                <div className="flex items-center gap-2">
                  <Palette className="size-3.5 text-primary shrink-0" />
                  <span>Aparência & Interface</span>
                </div>
              </SelectItem>
              <SelectItem value="integracoes" className="text-xs font-medium cursor-pointer">
                <div className="flex items-center gap-2">
                  <Sparkles className="size-3.5 text-primary shrink-0" />
                  <span>Integrações & IA</span>
                </div>
              </SelectItem>
              <SelectItem value="avancado" className="text-xs font-medium cursor-pointer">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="size-3.5 text-primary shrink-0" />
                  <span>Avançado</span>
                </div>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Abas no Desktop */}
        <div className="hidden sm:block overflow-x-auto pb-1 -mx-2 px-2 sm:mx-0 sm:px-0">
          <TabsList className="h-auto p-1 gap-1 flex-wrap sm:flex-nowrap w-full sm:w-auto">
            <TabsTrigger value="empresa" className="gap-2 px-3.5 py-2 text-xs sm:text-sm">
              <Building2 className="size-4 shrink-0" />
              <span>Empresa & Perfil</span>
            </TabsTrigger>
            <TabsTrigger value="operacao" className="gap-2 px-3.5 py-2 text-xs sm:text-sm">
              <SlidersHorizontal className="size-4 shrink-0" />
              <span>Rotina & Prazos</span>
            </TabsTrigger>
            <TabsTrigger value="aparencia" className="gap-2 px-3.5 py-2 text-xs sm:text-sm">
              <Palette className="size-4 shrink-0" />
              <span>Aparência & Interface</span>
            </TabsTrigger>
            <TabsTrigger value="integracoes" className="gap-2 px-3.5 py-2 text-xs sm:text-sm">
              <Sparkles className="size-4 shrink-0" />
              <span>Integrações & IA</span>
            </TabsTrigger>
            <TabsTrigger value="avancado" className="gap-2 px-3.5 py-2 text-xs sm:text-sm">
              <ShieldAlert className="size-4 shrink-0" />
              <span>Avançado</span>
            </TabsTrigger>
          </TabsList>
        </div>

        {/* ─── ABA 1: EMPRESA & PERFIL ────────────────────────────── */}
        <TabsContent value="empresa" className="space-y-6">
          <AvatarLogoSection
            avatarUrl={settings?.avatar || user?.photoURL || undefined}
            logoUrl={settings?.logo}
            userInitials={userInitials}
            uploading={uploading}
            onImageUpload={handleImageUpload}
            onImageRemove={handleImageRemove}
          />

          <BusinessInfoSection
            businessInfo={businessInfo}
            onChange={setBusinessInfo}
            onSave={handleBusinessInfoSave}
            saving={savingBusinessInfo}
          />
        </TabsContent>

        {/* ─── ABA 2: OPERAÇÃO & PRAZOS ──────────────────────────── */}
        <TabsContent value="operacao" className="space-y-6">
          <OperationsSection
            deliveryAlertDays={deliveryAlertDays}
            onDeliveryAlertDaysChange={setDeliveryAlertDays}
            defaultDeliveryDays={defaultDeliveryDays}
            onDefaultDeliveryDaysChange={setDefaultDeliveryDays}
            defaultPaymentMethod={defaultPaymentMethod}
            onDefaultPaymentMethodChange={setDefaultPaymentMethod}
            autoArchiveCompletedOrders={autoArchiveCompletedOrders}
            onAutoArchiveCompletedOrdersChange={setAutoArchiveCompletedOrders}
            autoArchiveDays={autoArchiveDays}
            onAutoArchiveDaysChange={setAutoArchiveDays}
            customerTiers={customerTiers}
            onCustomerTiersChange={setCustomerTiers}
            onSave={handleOperationsSave}
            saving={savingOperations}
          />

          <WhatsAppTemplateSection
            whatsappGreeting={whatsappGreeting}
            onWhatsappGreetingChange={setWhatsappGreeting}
            whatsappSignature={whatsappSignature}
            onWhatsappSignatureChange={setWhatsappSignature}
            whatsappOrderTemplate={whatsappOrderTemplate}
            onWhatsappOrderTemplateChange={setWhatsappOrderTemplate}
            whatsappOrderAction={whatsappOrderAction}
            onWhatsappOrderActionChange={setWhatsappOrderAction}
            whatsappNoticeReadyTemplate={whatsappNoticeReadyTemplate}
            onWhatsappNoticeReadyTemplateChange={setWhatsappNoticeReadyTemplate}
            whatsappNoticePickupTemplate={whatsappNoticePickupTemplate}
            onWhatsappNoticePickupTemplateChange={setWhatsappNoticePickupTemplate}
            whatsappNoticePaymentTemplate={whatsappNoticePaymentTemplate}
            onWhatsappNoticePaymentTemplateChange={setWhatsappNoticePaymentTemplate}
            pixKey={pixKey}
            onPixKeyChange={setPixKey}
            onSave={handleWhatsappSave}
            saving={savingWhatsappTemplate}
          />
        </TabsContent>

        {/* ─── ABA 3: APARÊNCIA & TELAS ──────────────────────────── */}
        <TabsContent value="aparencia" className="space-y-6">
          <AppearanceSection
            theme={theme}
            onThemeChange={setTheme}
            selectedColorTheme={selectedColorTheme}
            onColorThemeChange={setSelectedColorTheme}
            customColorHex={customColorHex}
            onCustomColorHexChange={setCustomColorHex}
            onSave={handlePersonalizationSave}
            saving={savingPersonalization}
          />

          <OrderTrackingTemplateSection
            settings={settings}
            businessName={settings?.businessName || ''}
            logo={settings?.logo || ''}
            onLogoUpload={uploadOrderTrackingLogo}
            onSave={(orderTrackingTemplate) => updateSettings({ orderTrackingTemplate })}
          />

          <HeaderFooterCustomizationSection
            headerSticky={headerSticky}
            onHeaderStickyChange={setHeaderSticky}
            headerLogoStyle={headerLogoStyle}
            onHeaderLogoStyleChange={setHeaderLogoStyle}
            headerShowTagline={headerShowTagline}
            onHeaderShowTaglineChange={setHeaderShowTagline}
            headerShowQuickNew={headerShowQuickNew}
            onHeaderShowQuickNewChange={setHeaderShowQuickNew}
            headerShowAiCopilot={headerShowAiCopilot}
            onHeaderShowAiCopilotChange={setHeaderShowAiCopilot}
            headerShowCatalogLink={headerShowCatalogLink}
            onHeaderShowCatalogLinkChange={setHeaderShowCatalogLink}
            headerShowQuickSearch={headerShowQuickSearch}
            onHeaderShowQuickSearchChange={setHeaderShowQuickSearch}
            headerShowHelpCenter={headerShowHelpCenter}
            onHeaderShowHelpCenterChange={setHeaderShowHelpCenter}
            headerStyle={headerStyle}
            onHeaderStyleChange={setHeaderStyle}
            headerVariant={headerVariant}
            onHeaderVariantChange={setHeaderVariant}
            footerMode={footerMode}
            onFooterModeChange={setFooterMode}
            footerShowSocialLinks={footerShowSocialLinks}
            onFooterShowSocialLinksChange={setFooterShowSocialLinks}
            footerShowContactInfo={footerShowContactInfo}
            onFooterShowContactInfoChange={setFooterShowContactInfo}
            footerShowVersion={footerShowVersion}
            onFooterShowVersionChange={setFooterShowVersion}
            footerShowScrollToTop={footerShowScrollToTop}
            onFooterShowScrollToTopChange={setFooterShowScrollToTop}
            onSave={handleHeaderFooterSave}
            saving={savingHeaderFooter}
          />

          <CardDensitySection
            compactCards={compactCards}
            onCompactCardsChange={setCompactCards}
            onSave={handleDensitySave}
            saving={savingDisplayPrefs}
          />

          <DashboardPrefsSection
            selectedCards={selectedCards}
            onSelectedCardsChange={setSelectedCards}
            defaultReportPeriod={defaultReportPeriod}
            onDefaultReportPeriodChange={setDefaultReportPeriod}
            onSave={handleDashboardPrefsSave}
            saving={savingDashboardPrefs}
          />

          <NavigationOrderSection
            navOrder={navOrder}
            onNavOrderChange={setNavOrder}
            onSave={handleNavOrderSave}
            saving={savingNavOrder}
          />
        </TabsContent>

        {/* ─── ABA 4: INTEGRAÇÕES & IA ───────────────────────────── */}
        <TabsContent value="integracoes" className="space-y-6">
          {/* Atalho para Vitrine / Catálogo Público */}
          {isAdmin && (
            <Card>
              <CardHeader>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <CardTitle className="flex items-center gap-2">
                      <Store className="size-5 text-primary" />
                      Lojinha Online & Vitrine Pública
                    </CardTitle>
                    <CardDescription>
                      Personalize banners rotativos, cabeçalho de destaque, avisos de entrega e rodapé da sua vitrine pública.
                    </CardDescription>
                  </div>
                  <Link to="/personalizar-lojinha">
                    <Button variant="outline" size="sm" className="gap-1.5 shrink-0">
                      <ExternalLink className="size-4" />
                      Abrir Personalização Completa
                    </Button>
                  </Link>
                </div>
              </CardHeader>
            </Card>
          )}

          {/* Alexa Skill */}
          <AlexaSettingsSection isAdmin={isAdmin} />

          {/* Assistentes Externos & ChatGPT (MCP) */}
          <McpSettingsSection isAdmin={isAdmin} />

          {/* Integração SuperFrete (Uso interno do ateliê) */}
          {isSuperfreteDevEnvironment && (
            <SuperfreteSettingsSection
              isAdmin={isAdmin}
              settings={settings}
              onSave={handleSuperfreteSave}
              saving={savingSuperfrete}
            />
          )}
        </TabsContent>

        {/* ─── ABA 5: AVANÇADO & SEGURANÇA ───────────────────────── */}
        <TabsContent value="avancado" className="space-y-6">
          {!isProductionAppHost() && <BackendRoutingSettingsSection isAdmin={isAdmin} />}
          <SessionSecuritySection
            value={sessionIdleTimeoutMinutes}
            saving={savingSessionIdleTimeout}
            onChange={setSessionIdleTimeoutMinutes}
            onSave={handleSessionIdleTimeoutSave}
          />

          {/* Informações da Conta */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-5 text-primary" />
                Minha Conta & Nível de Acesso
              </CardTitle>
              <CardDescription>
                Informações da conta autenticada no sistema
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-lg border border-border/70 bg-muted/20">
                <div className="space-y-1">
                  <p className="text-sm font-semibold">{user?.displayName || 'Usuário do Ateliê'}</p>
                  <p className="text-xs text-muted-foreground">{user?.email}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant={isAdmin ? 'default' : 'secondary'} className="text-xs">
                    {isAdmin ? 'Administrador' : 'Colaborador'}
                  </Badge>
                  {isAdmin && (
                    <Link to="/usuarios">
                      <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8">
                        <Users className="size-3.5" />
                        Gerenciar Equipe & Permissões
                      </Button>
                    </Link>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Reset / Zona de Perigo */}
          <DangerZoneSection onReset={handleReset} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default Settings;
