import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router';
import {
  ProductPricingRecipe,
  SupplyItem,
  PurchaseHistoryItem,
  Product,
  StudioPricingSettings,
  canAccessPricing,
} from '../types';
import { useAuth } from '../../contexts/AuthContext';
import { firebasePricingService } from '../../services/firebasePricingService';
import { firebaseProductService } from '../../services/firebaseProductService';
import { calculateHourlyRate } from '../utils/pricingCalculations';
import { formatCurrency } from '../utils/currency';
import { exportCostsToExcel } from '../utils/exportCostsExcel';
import { PricingCalculatorTab } from '../components/pricing/PricingCalculatorTab';
import { SuppliesTab } from '../components/pricing/SuppliesTab';
import { PurchaseHistoryTab } from '../components/pricing/PurchaseHistoryTab';
import { StudioSettingsTab } from '../components/pricing/StudioSettingsTab';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs';
import { Card, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import {
  Calculator,
  Layers,
  History,
  Settings2,
  Clock,
  Coins,
  FileSpreadsheet,
  ShieldAlert,
  Loader2,
  AlertTriangle,
  Plus,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { useOrders } from '../../contexts/OrdersContext';

export function Pricing() {
  const { userProfile, isAdmin, hasPermission } = useAuth();
  const { activePartnerId, isFilterActive, selectedFilterLabel, clearUserFilter } = useOrders();
  const targetUid = activePartnerId || userProfile?.uid;
  const canAccessStudioSettings = isAdmin || userProfile?.role === 'user' || userProfile?.role == null;

  // Permissões granulares de acesso ao módulo de Precificação & Custos
  const canView = isAdmin || hasPermission((p) => canAccessPricing(p, 'view'));
  const canCreate = isAdmin || hasPermission((p) => canAccessPricing(p, 'create'));
  const canEdit = isAdmin || hasPermission((p) => canAccessPricing(p, 'edit'));
  const canDelete = isAdmin || hasPermission((p) => canAccessPricing(p, 'delete'));

  const [searchParams, setSearchParams] = useSearchParams();
  type PricingTabType = 'supplies' | 'recipes' | 'history' | 'studioSettings';
  const validPricingTabs: readonly PricingTabType[] = canAccessStudioSettings
    ? ['supplies', 'recipes', 'history', 'studioSettings']
    : ['supplies', 'recipes', 'history'];

  const tabParam = searchParams.get('tab') as PricingTabType;
  const initialTab: PricingTabType = validPricingTabs.includes(tabParam) ? tabParam : 'supplies';
  const [activeTab, setActiveTab] = useState<string>(initialTab);

  const handleTabChange = (val: string) => {
    setActiveTab(val);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', val);
      return next;
    }, { replace: true });
  };

  useEffect(() => {
    const currentTab = searchParams.get('tab');
    if (currentTab && validPricingTabs.includes(currentTab as any) && currentTab !== activeTab) {
      setActiveTab(currentTab);
    }
  }, [searchParams]);

  useEffect(() => {
    if (!canAccessStudioSettings && activeTab === 'studioSettings') {
      setActiveTab('supplies');
    }
  }, [activeTab, canAccessStudioSettings]);

  const [recipes, setRecipes] = useState<ProductPricingRecipe[]>([]);
  const [supplies, setSupplies] = useState<SupplyItem[]>([]);
  const [historyItems, setHistoryItems] = useState<PurchaseHistoryItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [studioSettings, setStudioSettings] = useState<StudioPricingSettings | null>(null);
  const [studioSettingsUserId, setStudioSettingsUserId] = useState<string | null>(null);

  const [loadingRecipes, setLoadingRecipes] = useState(true);
  const [loadingSupplies, setLoadingSupplies] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const [openAddSupplyTrigger, setOpenAddSupplyTrigger] = useState<number>(0);
  const [openAddPurchaseTrigger, setOpenAddPurchaseTrigger] = useState<number>(0);
  const [openAddRecipeTrigger, setOpenAddRecipeTrigger] = useState<number>(0);

  useEffect(() => {
    if (!canView) return;
    let active = true;

    setLoadingSupplies(true);
    setLoadingRecipes(true);
    setLoadingHistory(true);

    // Carregar configurações do ateliê
    if (canAccessStudioSettings) {
      setStudioSettings(null);
      setStudioSettingsUserId(null);
      firebasePricingService.getStudioSettings(targetUid).then((settings) => {
        if (!active) return;
        setStudioSettings(settings);
        setStudioSettingsUserId(targetUid || null);
      }).catch((error) => {
        if (active) console.error(error);
      });
    } else {
      setStudioSettings(null);
      setStudioSettingsUserId(null);
    }

    // Carregar produtos para vinculação
    firebaseProductService.getProducts(targetUid).then(setProducts).catch(console.error);

    // Assinar Insumos em tempo real
    const unsubSupplies = firebasePricingService.subscribeToSupplies((list) => {
      setSupplies(list);
      setLoadingSupplies(false);
    }, targetUid);

    // Assinar Fichas Técnicas em tempo real
    const unsubRecipes = firebasePricingService.subscribeToRecipes((list) => {
      setRecipes(list);
      setLoadingRecipes(false);
    }, targetUid);

    // Assinar Histórico de Compras em tempo real
    const unsubHistory = firebasePricingService.subscribeToPurchaseHistory((list) => {
      setHistoryItems(list);
      setLoadingHistory(false);
    }, targetUid);

    return () => {
      active = false;
      unsubSupplies();
      unsubRecipes();
      unsubHistory();
    };
  }, [canAccessStudioSettings, canView, targetUid]);

  const refreshProducts = async () => {
    try {
      const list = await firebaseProductService.getProducts(targetUid);
      setProducts(list);
    } catch (err) {
      console.error(err);
    }
  };

  const handleExportExcel = async () => {
    try {
      await exportCostsToExcel(supplies, historyItems, recipes);
      toast.success('Planilha Excel de Custos gerada com sucesso!', {
        description: 'Planilha exportada com as 3 abas completas (Cadastro de Custos, Histórico de Compras e Custo por Produto).',
      });
    } catch (err) {
      console.error('Erro ao gerar planilha Excel:', err);
      toast.error('Não foi possível gerar a planilha Excel.');
    }
  };

  // Bloqueio de visualização se o usuário não possuir permissão
  if (!canView) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] p-6 text-center">
        <div className="p-4 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-600 mb-4">
          <ShieldAlert className="size-8" />
        </div>
        <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100 mb-2">Acesso restrito</h2>
        <p className="text-sm text-muted-foreground max-w-md">
          Seu perfil de usuário não possui permissão para visualizar o módulo de Precificação & Custos de Insumos.
          Solicite a liberação a um administrador da equipe se necessário.
        </p>
      </div>
    );
  }

  const currentHourly = calculateHourlyRate(studioSettings || undefined);

  // Insumos com estoque baixo ou em alerta de reposição
  const lowStockCount = supplies.filter(
    (s) =>
      (s.currentStock !== undefined && s.minStock !== undefined && s.minStock > 0 && s.currentStock <= s.minStock) ||
      Boolean(s.needsReorder)
  ).length;

  return (
    <div className="space-y-6 pb-12">
      {/* Header com Identidade e Exportação Excel */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-foreground flex items-center gap-2.5">
              <Coins className="size-7 text-primary" />
              Precificação & Custos de Insumos
            </h1>
            {!isAdmin && userProfile?.role === 'funcionario' && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground border">
                Acesso Equipe
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Gestão inteligente de compras, ficha técnica de produtos e custos de produção para o Ateliê Luisices.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap">
          <Button
            type="button"
            variant="outline"
            className="gap-2 bg-card hover:bg-muted text-xs h-9 border-primary/30 hover:border-primary/60 shadow-sm w-full sm:w-auto justify-center"
            onClick={handleExportExcel}
            title="Download da planilha Excel (.xlsx) com as 3 abas"
          >
            <FileSpreadsheet className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-semibold truncate">
              <span className="hidden sm:inline">Exportar Planilha </span>Excel (.xlsx)
            </span>
          </Button>

          {canCreate && activeTab === 'supplies' && (
            <Button
              type="button"
              onClick={() => setOpenAddSupplyTrigger(Date.now())}
              className="gap-2 bg-primary text-primary-foreground rounded-xl shadow-md hover:bg-primary/90 active:scale-95 transition-all text-xs h-9 font-semibold px-4 w-full sm:w-auto justify-center"
            >
              <Plus className="size-4" />
              Novo Insumo
            </Button>
          )}

          {canCreate && activeTab === 'history' && (
            <Button
              type="button"
              onClick={() => setOpenAddPurchaseTrigger(Date.now())}
              className="gap-2 bg-primary text-primary-foreground rounded-xl shadow-md hover:bg-primary/90 active:scale-95 transition-all text-xs h-9 font-semibold px-4 w-full sm:w-auto justify-center"
            >
              <Plus className="size-4" />
              Lançar Compra
            </Button>
          )}

          {canCreate && activeTab === 'recipes' && (
            <Button
              type="button"
              onClick={() => setOpenAddRecipeTrigger(Date.now())}
              className="gap-2 bg-primary text-primary-foreground rounded-xl shadow-md hover:bg-primary/90 active:scale-95 transition-all text-xs h-9 font-semibold px-4 w-full sm:w-auto justify-center"
            >
              <Plus className="size-4" />
              Nova Ficha Técnica
            </Button>
          )}
        </div>
      </div>

      {/* Indicador de Filtro de Parceiro Ativo para Admin */}
      {isFilterActive && (
        <div className="flex items-center justify-between gap-3 p-3 sm:p-3.5 rounded-xl border border-primary/25 bg-primary/5 text-primary text-sm shadow-sm backdrop-blur-sm animate-in fade-in duration-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex size-7 items-center justify-center rounded-full bg-primary/10 shrink-0">
              <Users className="size-4" />
            </div>
            <span className="truncate">
              Exibindo custos e insumos do parceiro: <strong>{selectedFilterLabel}</strong> ({supplies.length} insumos, {recipes.length} fichas)
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearUserFilter}
            className="h-7 text-xs px-2.5 text-primary hover:bg-primary/10 shrink-0"
            title="Limpar filtro e exibir seus próprios custos e insumos"
          >
            Ver meus insumos
          </Button>
        </div>
      )}

      {/* Mini Cards de Indicadores Rápidos */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <Card className="bg-card/50">
          <CardContent className="p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3">
            <div className="p-2 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
              <Layers className="size-4 sm:size-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] sm:text-[11px] font-medium text-muted-foreground truncate">Cadastro de Insumos</div>
              <div className="text-base sm:text-xl font-bold truncate">{supplies.length} itens</div>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50">
          <CardContent className="p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3">
            <div className="p-2 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
              <History className="size-4 sm:size-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] sm:text-[11px] font-medium text-muted-foreground truncate">Histórico de Compras</div>
              <div className="text-base sm:text-xl font-bold truncate">{historyItems.length} compras</div>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50">
          <CardContent className="p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3">
            <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
              <Calculator className="size-4 sm:size-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] sm:text-[11px] font-medium text-muted-foreground truncate">Custo por Produto</div>
              <div className="text-base sm:text-xl font-bold truncate">{recipes.length} fichas</div>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50">
          <CardContent className="p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3">
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
              <Clock className="size-4 sm:size-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] sm:text-[11px] font-medium text-muted-foreground truncate">Hora de Trabalho</div>
              <div className="text-base sm:text-xl font-bold text-emerald-600 dark:text-emerald-400 truncate">
                {formatCurrency(currentHourly.hourlyRate)}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Navegação entre as 4 Abas Estruturadas */}
      <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-6">
        <TabsList className="grid grid-cols-2 md:grid-cols-4 w-full h-auto p-1 bg-muted/60 gap-1">
          <TabsTrigger value="supplies" className="text-xs sm:text-sm gap-1.5 sm:gap-2 py-2 px-2 sm:px-3">
            <Layers className="size-3.5 sm:size-4 shrink-0" />
            <span className="truncate">Insumos & Custos</span>
          </TabsTrigger>
          <TabsTrigger value="history" className="text-xs sm:text-sm gap-1.5 sm:gap-2 py-2 px-2 sm:px-3">
            <History className="size-3.5 sm:size-4 shrink-0" />
            <span className="truncate">Histórico de Compras</span>
          </TabsTrigger>
          <TabsTrigger value="recipes" className="text-xs sm:text-sm gap-1.5 sm:gap-2 py-2 px-2 sm:px-3">
            <Calculator className="size-3.5 sm:size-4 shrink-0" />
            <span className="truncate">Fichas & Precificação</span>
          </TabsTrigger>
          {canAccessStudioSettings && (
            <TabsTrigger value="studioSettings" className="text-xs sm:text-sm gap-1.5 sm:gap-2 py-2 px-2 sm:px-3">
              <Settings2 className="size-3.5 sm:size-4 shrink-0" />
              <span className="truncate">Custos Fixos & Hora</span>
            </TabsTrigger>
          )}
        </TabsList>

        {/* Aba 1: Cadastro de Custos (Insumos) */}
        <TabsContent value="supplies" className="space-y-4 focus-visible:outline-none">
          <SuppliesTab
            supplies={supplies}
            loading={loadingSupplies}
            canCreate={canCreate}
            canEdit={canEdit}
            canDelete={canDelete}
            openAddSupplyTrigger={openAddSupplyTrigger}
            onAddSupplyTriggerConsumed={() => setOpenAddSupplyTrigger(0)}
          />
        </TabsContent>

        {/* Aba 2: Histórico de Compras */}
        <TabsContent value="history" className="space-y-4 focus-visible:outline-none">
          <PurchaseHistoryTab
            historyItems={historyItems}
            supplies={supplies}
            loading={loadingHistory}
            canCreate={canCreate}
            canEdit={canEdit}
            canDelete={canDelete}
            openAddPurchaseTrigger={openAddPurchaseTrigger}
            onAddPurchaseTriggerConsumed={() => setOpenAddPurchaseTrigger(0)}
          />
        </TabsContent>

        {/* Aba 3: Custo por Produto (Fichas Técnicas) */}
        <TabsContent value="recipes" className="space-y-4 focus-visible:outline-none">
          <PricingCalculatorTab
            recipes={recipes}
            supplies={supplies}
            products={products}
            studioSettings={studioSettings}
            loading={loadingRecipes}
            canCreate={canCreate}
            canEdit={canEdit}
            canDelete={canDelete}
            onProductSynced={refreshProducts}
            openAddRecipeTrigger={openAddRecipeTrigger}
            onAddRecipeTriggerConsumed={() => setOpenAddRecipeTrigger(0)}
          />
        </TabsContent>

        {/* Aba 4: Custos do Ateliê & Hora */}
        {canAccessStudioSettings && (
          <TabsContent value="studioSettings" className="space-y-4 focus-visible:outline-none">
            <StudioSettingsTab
              key={targetUid || 'current-user'}
              initialSettings={studioSettingsUserId === targetUid ? studioSettings : null}
              settingsUserId={targetUid}
              canEdit={canEdit}
              onSettingsSaved={(saved) => {
                setStudioSettings(saved);
                setStudioSettingsUserId(targetUid || null);
              }}
            />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

export default Pricing;
