export type OrderStatus = 'pending' | 'in-progress' | 'completed' | 'cancelled';
export type PaymentStatus = 'pending' | 'partial' | 'paid';
export type PaymentMethod = 'pix' | 'cash' | 'credit' | 'debit' | 'transfer';
export type QuoteStatus = 'draft' | 'sent' | 'approved' | 'rejected' | 'expired';

// Workflow de produção - 7 etapas
export type ProductionStep =
  | 'design'
  | 'approval'
  | 'printing'
  | 'cutting'
  | 'assembly'
  | 'quality-check'
  | 'packaging';

export interface ProductionWorkflow {
  currentStep: ProductionStep;
  steps: {
    [key in ProductionStep]: {
      completed: boolean;
      completedAt?: string;
      completedBy?: string;
      notes?: string;
    };
  };
  startedAt?: string;
  estimatedCompletionDate?: string;
}

export interface Tag {
  name: string;
  color: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  address?: string; // campo legado
  street?: string;
  number?: string;
  complement?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  notes?: string;
  birthday?: string; // formato YYYY-MM-DD
  status?: 'active' | 'vip' | 'recurring' | 'defaulter' | 'partner'; // status do cliente
  photoUrl?: string; // foto do cliente
  createdAt: string;
  userId: string;
  totalOrders?: number;
  totalSpent?: number;
  lastOrderDate?: string;
}

export interface Payment {
  status: PaymentStatus;
  method: PaymentMethod | null;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  paymentDate: string | null;
  notes: string | null;
  history: PaymentHistory[] | null;
}

export interface PaymentHistory {
  amount: number;
  date: string;
  method: PaymentMethod;
  notes?: string;
  count?: number; // Contagem ponderada de transações quando consolidado
}

export interface Order {
  id: string;
  customerName: string;
  customerPhone: string;
  customerId?: string; // Link para Customer
  productName: string;
  quantity: number;
  price: number;
  /** Optional voice-order pricing metadata when an exact unit price was recorded. */
  pricingMode?: 'unit' | 'total' | string;
  unitPrice?: number | null;
  items?: OrderItem[] | null;
  status: OrderStatus;
  deliveryDate: string;
  notes?: string | null;
  createdAt: string;
  updatedAt?: string;
  tags?: Tag[] | null;
  payment?: Payment;
  userId: string;
  createdByName?: string;
  assignedTo?: string | null;
  assignedToName?: string | null;
  assignedAt?: string | null;
  assignedBy?: string | null;
  productionWorkflow?: ProductionWorkflow;
  attachments?: OrderAttachment[];
  orderNumber?: string;
  isExchange?: boolean;    // Permuta / parceria
  exchangeNotes?: string | null;  // Detalhes da permuta
  exchangeItems?: ExchangeItem[] | null; // Itens recebidos na permuta
  cardColor?: string | null;      // Cor de destaque do card
  realCost?: number;       // Custo real da produção
  version?: number;        // Versão para controle de concorrência
  source?: 'web' | 'alexa' | 'store' | 'chatgpt-mcp' | 'chatgpt' | 'mcp-api-key' | 'mcp-external' | string; // Origem confiável do pedido
  catalogOrderId?: string | null; // Vínculo com o pedido da lojinha convertido neste pedido (origem lojinha)
  createdByUid?: string;   // UID do criador
  voiceDraftId?: string;   // Rascunho de voz de origem
  voiceConfirmationMode?: 'voice_confirm' | 'app_approval';
  isArchived?: boolean;    // Pedido arquivado (fora do painel principal para não poluir a tela)
  archivedAt?: string | null; // Data/hora do arquivamento em formato ISO
  archivedBy?: string | null; // UID do usuário que realizou o arquivamento
  idempotencyKey?: string;
  requiresFinancialApproval?: boolean;
  financialWarning?: string | null;
  // Integração Logística / SuperFrete (opcional)
  shippingTagId?: string | null;
  shippingStatus?: 'pending' | 'pending_payment' | 'payment_unconfirmed' | 'released' | 'posted' | 'delivered' | 'canceled' | string | null;
  shippingTrackingNumber?: string | null;
  shippingLabelUrl?: string | null;
  shippingServiceId?: number | string | null;
  shippingServiceName?: string | null;
  shippingCost?: number | null;
  shippingUpdatedAt?: string | null;
  /** Indica apenas se existe um link público ativo; o hash secreto não é exposto ao cliente. */
  hasPublicTracking?: boolean;
  publicTrackingLinkId?: string;
  publicTrackingExpiresAt?: string | null;
}

export interface OrderItem {
  name: string;
  quantity: number;
  unitPrice: number;
  price?: number;
  isGift?: boolean;
}

export interface ExchangeItem {
  name: string;
  quantity: number;
  value?: number; // valor estimado (combinado ou recebido)
  /** 'promised' = combinado/previsto; 'received' = efetivamente recebido. Ausente em registros legados (tratado como combinado). */
  status?: 'promised' | 'received';
  receivedAt?: string | null;
}

export interface OrderAttachment {
  url: string;        // URL original (full size)
  thumbnail?: string; // URL da thumbnail gerada (webp, max 300px)
  name?: string;      // Nome original do arquivo
  isPdf?: boolean;
}

// ─── Orçamentos ───────────────────────────────────────────────────────────────

export interface QuoteItem {
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface Product {
  id: string;
  userId: string;
  name: string;
  unitPrice: number;
  description?: string;
  category?: string;
  photoUrl?: string;
  createdAt: string;
  updatedAt?: string;
  recipeId?: string;
  unitCost?: number;
  profitMargin?: number;
  isPublic?: boolean;          // Exibir no catálogo online público
  leadTimeDays?: number;      // Prazo de confecção em dias úteis
  badge?: string;             // Selo de destaque (ex: "Mais Vendido", "Lançamento")
  isCustomizable?: boolean;   // Permite personalização com nome
}

export interface Quote {
  id: string;
  quoteNumber: string;
  userId: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  customerAddress?: string;
  customerId?: string;
  items: QuoteItem[];       // Itens / produtos do orçamento
  totalPrice: number;       // Soma automática dos itens
  status: QuoteStatus;
  deliveryDate: string;     // Prazo estimado de entrega
  validUntil?: string;      // Validade do orçamento
  notes?: string;
  tags?: Tag[];
  cardColor?: string;
  isExchange?: boolean;
  exchangeNotes?: string;
  discount?: number;              // Valor do desconto
  discountType?: 'percent' | 'fixed'; // Tipo: percentual ou valor fixo
  paymentCondition?: string;       // Ex: "50% entrada + 50% na entrega"
  deliveryType?: 'pickup' | 'delivery'; // Retirada ou entrega
  deliveryAddress?: string;        // Endereço de entrega (se deliveryType === 'delivery')
  rejectionReason?: string;        // Motivo da rejeição
  orderId?: string;         // Preenchido após aprovação → conversão em pedido
  orderNumber?: string;     // Número do pedido gerado
  version?: number;         // Versão otimista, só anda pela callable updateQuote
  createdAt: string;
  sentAt?: string;          // Data de envio ao cliente
  approvedAt?: string;      // Data de aprovação
  rejectedAt?: string;      // Data de rejeição
  expiredAt?: string;       // Data de expiração
  updatedAt?: string;
}

// ─────────────────────────────────────────────────────────────────────────────

export interface WeekDay {
  date: string;
  dayName: string;
  orders: Order[];
}

// Estatísticas e analytics
export interface DashboardStats {
  totalRevenue: number;
  totalOrders: number;
  pendingOrders: number;
  inProgressOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  pendingPayments: number;
  totalProfit?: number;
  averageOrderValue: number;
  topCustomers: Customer[];
}

export interface SalesReport {
  period: string;
  totalRevenue: number;
  totalOrders: number;
  topProducts: { name: string; quantity: number; revenue: number }[];
  paymentMethods: { method: PaymentMethod; total: number; count: number }[];
}

// Alertas e notificações
export interface DeliveryAlert {
  orderId: string;
  customerName: string;
  productName: string;
  deliveryDate: string;
  daysUntilDelivery: number;
  status: OrderStatus;
}

// Configurações do usuário
export interface UserSettings {
  userId: string;
  businessName?: string;
  notifications: {
    deliveryAlerts: boolean;
    paymentReminders: boolean;
    daysBeforeDelivery: number; // Quantos dias antes alertar
  };
  workflow: {
    enabledSteps: ProductionStep[];
    requireApproval: boolean;
  };
  defaultValues: {
    profitMargin?: number; // Margem de lucro padrão em %
    deliveryDays?: number; // Prazo de entrega padrão em dias
  };
}

// ─── Gallery ──────────────────────────────────────────────────────────────────

export interface GalleryItem {
  id: string;
  userId: string;
  title: string;
  description?: string;
  imageUrl: string;
  customerId?: string;
  customerName?: string;
  orderId?: string;
  orderNumber?: string;
  tags?: Tag[];
  createdAt: string;
  aiDescription?: string;
  aiTags?: string[];
  productType?: string;
  colors?: string[];
  aiAnalyzedAt?: string;
}

// ─── User Management ─────────────────────────────────────────────────────────

export type UserRole = 'admin' | 'user' | 'funcionario';

export interface ModulePermission {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
}

export interface Permission {
  dashboard: boolean;
  orders: ModulePermission;
  archivedOrders?: ModulePermission | boolean; // Permissão granular para arquivamento de pedidos
  customers: ModulePermission;
  products: ModulePermission;
  quotes: ModulePermission;
  gallery: ModulePermission;
  reports: boolean;
  exchanges: boolean;
  settings: boolean;
  users: ModulePermission;
  emails?: ModulePermission | boolean;
  pricing?: ModulePermission | boolean;
  store?: boolean;
  storeProducts?: ModulePermission;
  whatsapp?: boolean;
  aiCopilot?: boolean;
  superfrete?: boolean;
  mcpAccess?: boolean;
  mcpScopes?: string[];
}

/**
 * Utilitário de permissão para o módulo de E-mails (Central e Envio de E-mails).
 * Ações granulares:
 * - 'view': Acessar e visualizar a Central de E-mails (inbox, enviados, histórico)
 * - 'create': Enviar e-mails (a partir de pedidos, orçamentos ou avulso)
 * - 'edit': Alterar status de e-mails (lido, favorito, arquivado)
 * - 'delete': Excluir e-mails (da caixa de entrada ou enviados)
 *
 * Suporta perfis legados (onde emails é boolean) e perfis detalhados (onde emails é ModulePermission).
 */
export function canAccessEmails(
  permissions?: Permission | null,
  action: keyof ModulePermission = 'view'
): boolean {
  if (!permissions) return false;
  const p = permissions.emails;
  if (typeof p === 'boolean') return p;
  if (p && typeof p === 'object') return Boolean(p[action]);
  return false;
}

/**
 * Utilitário de permissão para o módulo de Precificação & Custos de Insumos.
 * Suporta perfis legados (onde pricing é boolean) e perfis detalhados (onde pricing é ModulePermission).
 */
export function canAccessPricing(
  permissions?: Permission | null,
  action: keyof ModulePermission = 'view'
): boolean {
  if (!permissions) return false;
  const p = permissions.pricing;
  if (typeof p === 'boolean') return p;
  if (p && typeof p === 'object') return Boolean(p[action]);
  return false;
}

/**
 * Utilitário de permissão para a Área de Pedidos Arquivados.
 * Ações granulares:
 * - 'view': Acessar e visualizar pedidos arquivados (menu, rota e abas)
 * - 'create': Arquivar pedidos concluídos (ação de arquivamento)
 * - 'edit': Desarquivar pedidos (restaurar de volta para o painel de produção)
 * - 'delete': Excluir pedidos arquivados permanentemente
 *
 * Suporta perfis legados (onde archivedOrders não está definido, herdando de orders).
 */
export function canAccessArchivedOrders(
  permissions?: Permission | null,
  action: keyof ModulePermission = 'view'
): boolean {
  if (!permissions) return false;
  const p = permissions.archivedOrders ?? permissions.orders;
  if (typeof p === 'boolean') return p;
  if (p && typeof p === 'object') return Boolean(p[action]);
  return false;
}

export interface StoreProduct {
  id: string;
  name: string;
  price: number;
  category: string;
  description: string;
  imageUrl?: string;
  images?: Array<{ id: string; url: string; storagePath: string | null }>;
  galleryRevision?: number;
  leadTimeDays: number;
  badge?: string;
  isCustomizable: boolean;
  active: boolean;
  status?: 'active' | 'paused' | 'hidden';
  order?: number;
  internalProductId?: string;
  createdAt: string;
  updatedAt?: string;
}

export type CatalogOrderStatus = 'received' | 'in_contact' | 'converted' | 'cancelled';
export type CatalogOrderOperationalStatus = Exclude<CatalogOrderStatus, 'converted'>;

export interface CatalogOrderItem {
  productId: string;
  productName: string;
  price: number;
  quantity: number;
  customName?: string;
  leadTimeDays: number;
  imageUrl?: string;
}

export interface CatalogOrder {
  id: string;
  orderCode: string;
  customerNotes?: string;
  items: CatalogOrderItem[];
  totalItems: number;
  subtotal: number;
  status: CatalogOrderStatus;
  createdAt: string;
  updatedAt?: string;
  convertedOrderId?: string;
  isPriceTampered?: boolean;
  officialSubtotal?: number;
  submittedSubtotal?: number;
  priceWarning?: string;
  verifiedByServer?: boolean;
  idempotencyKey?: string;
}

// ─── Pricing & Costs (Papelaria Personalizada & Ateliê Luisices) ──────────────

export type SupplyUnit = 'folha' | 'metro' | 'cm' | 'unidade' | 'ml' | 'g' | 'pacote' | 'rolo' | 'kit' | 'par';

export type SupplyCategory =
  | 'papeis'
  | 'vinis'
  | 'botons'
  | 'canecas'
  | 'embalagens'
  | 'fitas_aviamentos'
  | 'adesivos_colas'
  | 'impressao_tintas'
  | 'laminacao_foils'
  | 'acrilicos'
  | 'chaveiros'
  | 'outros';

export interface SupplyItem {
  id: string;
  userId: string;
  name: string;                   // Nome do Insumo
  category: SupplyCategory;       // Categoria
  brandModel?: string | null;     // Marca / Modelo
  supplier?: string | null;       // Onde comprei / Fornecedor
  purchaseUrl?: string | null;    // Link da compra ou contato
  lastPurchaseDate?: string | null; // Data da última compra (YYYY-MM-DD)
  packageQuantity: number;        // Quantidade comprada
  unit: SupplyUnit;               // Unidade fracionada (ex: 'folha', 'unidade', 'cm')
  purchasePrice: number;          // Valor pago (R$)
  shippingCost?: number;          // Frete (R$)
  totalPrice?: number;            // Custo Total = purchasePrice + shippingCost
  unitCost: number;               // Custo unitário = totalPrice / packageQuantity
  notes?: string | null;          // Rendimento / Observações (ex: "pacote 200 fls", "calcular por cm²")
  currentStock?: number;          // Estoque atual
  minStock?: number;              // Estoque mínimo
  needsReorder?: boolean;         // "Comprar novamente?" (Status de reposição)
  lastPurchaseId?: string | null; // ID da última compra ativa que definiu o custo atual
  createdAt: string;
  updatedAt?: string;
}

export interface PurchaseHistoryItem {
  id: string;
  userId: string;
  supplyId: string;
  supplyName: string;
  category: SupplyCategory;
  date: string;                   // Data da compra (YYYY-MM-DD)
  store: string;                  // Loja / Fornecedor
  quantity: number;               // Quantidade comprada
  unit: SupplyUnit;
  price: number;                  // Valor pago (R$)
  shippingCost: number;           // Frete (R$)
  totalPrice: number;             // Valor final com frete
  unitCost: number;               // Custo unitário resultante
  notes?: string | null;
  createdAt: string;
  idempotencyKey?: string | null;
  status?: 'active' | 'cancelled';
  cancelledAt?: string | null;
  cancellationReason?: string | null;
  revertedQuantity?: number;
  unreversedQuantity?: number;
  previousSupplyState?: {
    unitCost: number;
    purchasePrice: number;
    shippingCost: number;
    totalPrice: number;
    packageQuantity: number;
    supplier?: string | null;
    lastPurchaseDate?: string | null;
    sourcePurchaseId?: string | null;
  } | null;
}

export interface RecipeItem {
  supplyId?: string | null;    // ID do insumo se veio do catálogo
  name: string;
  category?: SupplyCategory | null;
  unit: SupplyUnit;
  unitCost: number;            // Custo por unidade fracionada
  quantityUsed: number;        // Quantidade consumida por unidade do produto
  totalCost: number;           // unitCost * quantityUsed
  piecesPerSheet?: number | null; // Rendimento: quantas peças cabem por folha/unidade inteira
  useSheetRounding?: boolean;  // Se true, calcula folhas inteiras (Math.ceil)
  originalUnitCost?: number | null; // Custo histórico no momento da criação da ficha
  isCustomItem?: boolean;      // Item avulso sem cadastro prévio
}

export interface KitComponentItem {
  recipeId: string;
  recipeName: string;
  quantity: number;
  unitCost: number;
  suggestedUnitPrice: number;
}

export interface MonthlyFixedExpenses {
  rent?: number;               // Aluguel
  electricity?: number;        // Energia
  internet?: number;           // Internet
  meiTax?: number;             // DAS MEI
  softwareSubscriptions?: number; // Softwares (Canva, Silhouette, etc.)
  otherFixedExpenses?: number;    // Outros
}

export interface StudioPricingSettings {
  userId: string;
  desiredSalary: number;       // Pró-labore mensal desejado (ex: R$ 3000)
  workingDaysPerMonth: number; // Dias trabalhados/mês (ex: 20)
  workingHoursPerDay: number;  // Horas/dia (ex: 6)
  monthlyFixedExpenses: MonthlyFixedExpenses;
  defaultWasteMarginPercent: number;    // Perda padrão (ex: 10%)
  defaultPaymentFeePercent: number;     // Taxa de cartão padrão (ex: 4.5%)
  defaultProfitMarginPercent: number;  // Margem de lucro padrão (ex: 50%)
  updatedAt?: string;
}

export interface BatchTier {
  quantity: number;
  scaleDiscountPercent: number;
  unitCost: number;
  unitPrice: number;
  totalPrice: number;
  totalProfit: number;
}

export interface ProductPricingRecipe {
  id: string;
  userId: string;
  productId?: string | null;          // Vinculado a um Product existente
  productName: string;
  category?: string | null;
  items: RecipeItem[];
  materialsCost: number;
  wasteMarginPercent: number;
  materialsCostWithWaste: number;
  laborMode: 'time' | 'proportional';
  productionTimeMinutes?: number;
  setupTimeMinutes?: number;          // Tempo de preparação/arte por encomenda (min)
  hourlyRateApplied: number;
  proportionalPercent?: number;
  laborCost: number;
  fixedCostsShare: number;
  totalUnitCost: number;
  paymentFeePercent: number;
  profitMarginPercent: number;
  pricingMethod?: 'margin_on_sale' | 'markup_on_cost';
  breakevenPrice?: number;            // Preço mínimo para cobrir custos e taxas
  suggestedUnitPrice: number;
  manualUnitPrice?: number | null;
  batchTiers?: BatchTier[];
  isKit?: boolean;
  kitComponents?: KitComponentItem[];
  createdAt: string;
  updatedAt?: string;
}

export interface ProductionTrackingRecord {
  id: string;
  userId: string;
  recipeId?: string | null;
  productName: string;
  orderNumber?: string | null;
  date: string;
  plannedQuantity: number;
  plannedMinutes: number;
  actualMinutes: number;
  plannedMaterialsCost: number;
  actualMaterialsCost: number;
  salePrice: number;
  notes?: string | null;
  createdAt: string;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  permissions: Permission;
  active: boolean;
  status?: 'active' | 'paused' | 'hidden';
  createdAt: string;
  createdBy: string;
  invitedBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  authCreatedAt?: string;
  lastSignInAt?: string;
  accountMetadataLoaded?: boolean;
  passwordChangedAt?: string;
  lastPasswordResetRequestedAt?: string;
  whatsappPhone?: string;
  tokensValidAfterTime?: number;
  mcpSessionActive?: boolean;
  lastMcpConnectedAt?: string;
}

export const ADMIN_PERMISSIONS: Permission = {
  dashboard: true,
  orders:    { view: true, create: true, edit: true, delete: true },
  archivedOrders: { view: true, create: true, edit: true, delete: true },
  customers: { view: true, create: true, edit: true, delete: true },
  products:  { view: true, create: true, edit: true, delete: true },
  quotes:    { view: true, create: true, edit: true, delete: true },
  gallery:   { view: true, create: true, edit: true, delete: true },
  reports:   true,
  exchanges: true,
  settings:  true,
  users:     { view: true, create: true, edit: true, delete: true },
  emails:    { view: true, create: true, edit: true, delete: true },
  pricing:   { view: true, create: true, edit: true, delete: true },
  store:     true,
  storeProducts: { view: true, create: true, edit: true, delete: true },
  whatsapp:  true,
  aiCopilot: true,
  superfrete: true,
  mcpAccess: true,
};

export const DEFAULT_USER_PERMISSIONS: Permission = {
  dashboard: true,
  orders:    { view: true, create: true, edit: true, delete: false },
  archivedOrders: { view: true, create: true, edit: true, delete: false },
  customers: { view: true, create: true, edit: true, delete: true },
  products:  { view: true, create: false, edit: false, delete: false },
  quotes:    { view: true, create: true, edit: true, delete: true },
  gallery:   { view: true, create: true, edit: true, delete: true },
  reports:   false,
  exchanges: true,
  settings:  false,
  users:     { view: false, create: false, edit: false, delete: false },
  emails:    { view: false, create: false, edit: false, delete: false },
  pricing:   { view: true, create: true, edit: true, delete: true },
  store:     false,
  storeProducts: { view: false, create: false, edit: false, delete: false },
  whatsapp:  false,
  aiCopilot: false,
  superfrete: false,
  mcpAccess: true,
  mcpScopes: ['orders:read', 'orders:draft', 'orders:create', 'customers:read', 'pricing:estimate', 'gallery:read'],
};

export const EMPLOYEE_PERMISSIONS: Permission = {
  dashboard: true,
  orders:    { view: true, create: false, edit: true, delete: false },
  archivedOrders: { view: true, create: false, edit: false, delete: false },
  customers: { view: true, create: false, edit: false, delete: false },
  products:  { view: true, create: false, edit: false, delete: false },
  quotes:    { view: true, create: false, edit: false, delete: false },
  gallery:   { view: true, create: true, edit: false, delete: false },
  reports:   false,
  exchanges: false,
  settings:  false,
  users:     { view: false, create: false, edit: false, delete: false },
  emails:    { view: false, create: false, edit: false, delete: false },
  pricing:   { view: false, create: false, edit: false, delete: false },
  store:     false,
  storeProducts: { view: false, create: false, edit: false, delete: false },
  whatsapp:  false,
  aiCopilot: false,
  superfrete: false,
  mcpAccess: true,
  mcpScopes: ['orders:read', 'orders:draft', 'customers:read', 'gallery:read'],
};

// Tipos para sistema de compartilhamento de dados
export type SharedResourceType = 'orders' | 'customers' | 'quotes' | 'products' | 'gallery';

export interface SharedAccess {
  id: string;
  ownerId: string; // UID de quem compartilhou
  ownerEmail: string; // Email de quem compartilhou (para exibir na UI)
  ownerName: string; // Nome de quem compartilhou
  grantedToUserId: string; // UID de quem recebeu permissão
  grantedToEmail: string; // Email de quem recebeu
  resources: SharedResourceType[]; // Quais recursos foram compartilhados
  createdAt: string;
  expiresAt?: string; // Opcional - data de expiração do compartilhamento
  active: boolean;
  status?: 'active' | 'paused' | 'hidden'; // Permite desativar sem deletar
}

// ─── Central de E-mails Resend ────────────────────────────────────────────────

export interface EmailAttachment {
  id: string;
  filename: string;
  contentType: string;
  contentDisposition?: string | null;
  contentId?: string | null;
  size?: number;
  downloadUrl?: string;
}

export interface ReceivedEmail {
  id: string;
  resendId: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html?: string;
  text?: string;
  bodyPreview?: string;
  bodySizeBytes?: number;
  bodyStoragePaths?: { html?: string; text?: string };
  bodyUnavailableReason?: 'size_limit' | string;
  attachments?: EmailAttachment[];
  raw?: {
    download_url?: string;
    expires_at?: string;
  } | null;
  read: boolean;
  starred: boolean;
  archived?: boolean;
  spam?: boolean;
  spamScore?: number;
  spamReasons?: string[];
  trashed?: boolean;
  trashedAt?: string | null;
  receivedAt: string;
  createdAt?: any;
}

export interface SentEmail {
  id: string;
  resendId?: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html?: string;
  text?: string;
  status: 'sent' | 'failed' | 'pending';
  senderUid: string;
  senderEmail: string;
  trashed?: boolean;
  trashedAt?: string | null;
  sentAt: string;
  createdAt?: any;
}

export interface SendEmailPayload {
  idempotencyKey?: string;
  attachments?: { name: string; url: string }[];
  to: string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
}

export interface EmailUsage {
  daily: {
    used: number;
    limit: number | null;
    sent: number;
    received: number;
    resetsAt?: string | null;
  };
  monthly: {
    used: number;
    limit: number | null;
    sent: number;
    received: number;
    resetsAt?: string | null;
  };
  source?: 'resend_api' | 'firestore_fallback' | 'default';
}

// Histórico Financeiro de Vendas (Sales Ledger)
export interface SaleRecord {
  id: string; // id único, mapeado para o orderId para evitar duplicações
  orderId: string;
  orderNumber?: string;
  userId: string; // Dono da conta / criador do pedido
  assignedTo?: string; // UID do funcionário atribuído
  assignedToName?: string;
  customerId?: string | null;
  customerName: string;
  customerPhone?: string | null;
  productName: string;
  quantity: number;
  amount: number; // Valor monetário total
  isExchange?: boolean; // Permuta não representa faturamento monetário
  paymentStatus: PaymentStatus;
  paidAmount: number;
  paymentMethod?: PaymentMethod | null;
  date: string; // ISO string para ordenação e filtro por período
  deliveryDate?: string;
  status: OrderStatus; // 'completed' | 'in-progress' | 'pending' | 'cancelled'
  isDeletedFromOrders?: boolean; // Se o pedido foi removido da visão operacional
  isFinanciallyVoided?: boolean; // Pedido removido antes de qualquer recebimento; preservado no ledger para auditoria
  notes?: string | null;
  tags?: Tag[] | null;
  createdAt: string;
  updatedAt?: string;
}

export type LedgerPeriod = 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year' | 'all' | 'custom';

// Tipos para o Copiloto de IA Interno
export type AiOperationState = 'draft_prepared' | 'form_loaded' | 'user_confirmed' | 'backend_completed' | 'failed' | 'unconfirmed';

export interface AiOrderDraft {
  preparationStatus?: 'draft_prepared';
  paidAmount?: number;
  customerName: string;
  customerPhone?: string;
  productName: string;
  quantity?: number;
  unitPrice?: number;
  totalPrice?: number;
  deliveryDate?: string;
  notes?: string;
  paymentMethod?: PaymentMethod;
}

export interface AiWhatsAppDraft {
  preparationStatus?: 'draft_prepared' | 'identification_required';
  requiresIdentification?: boolean;
  preparationNotice?: string;
  orderNumber?: string;
  orderDetails?: { orderId: string; orderNumber?: string } | null;
  recipientPhone?: string;
  recipientName?: string;
  messageText: string;
  type: 'cobranca' | 'status_producao' | 'pronto_retirada' | 'orcamento' | 'confirmacao_pedido' | 'geral';
}

export interface AiPricingEstimate {
  productName: string;
  quantity: number;
  unitCost: number;
  suggestedUnitPrice: number;
  suggestedTotalPrice: number;
  profitMarginPercent?: number;
  contractVersion?: number;
  inputs?: Record<string, { value: number; source: 'argument' | 'configuration' | 'default'; label: string; invalidConfiguration?: boolean; configurationField?: string; argumentFields?: string[] }>;
  assumptions?: string[];
  requiresReview?: boolean;
  breakdown?: {
    rawMaterials?: number;
    materialsBase?: number;
    wasteMarginAmount?: number;
    totalMaterialsWithWaste?: number;
    directLaborPerUnit?: number;
    setupLaborPerUnit?: number;
    specializedLabor?: number;
    fixedCostsShare?: number;
    fixedCostsIncludedInLabor?: boolean;
    materials?: number;
    customization?: number;
    labor?: number;
  };
}

export interface AiCopilotReference {
  kind: 'customer' | 'order' | 'quote' | 'draft' | 'period' | 'order_query' | 'customer_query' | 'catalog_query' | 'team_query';
  id?: string;
  period?: string;
  query?: Record<string, unknown> | null;
  capturedAt: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  imageUrl?: string;
  orderDraft?: AiOrderDraft | null;
  whatsappDraft?: AiWhatsAppDraft | null;
  pricingEstimate?: AiPricingEstimate | null;
  galleryItems?: Array<{
    id: string;
    title: string;
    description?: string;
    imageUrl: string;
    productType?: string;
    customerName?: string;
    orderNumber?: string;
    tags?: string[];
    aiTags?: string[];
  }> | null;
  references?: AiCopilotReference[] | null;
  // Feedback da Fase B do aprendizado: veredito já enviado para esta
  // mensagem (null/ausente = ainda não avaliou). Um feedback por mensagem.
  feedback?: 'up' | 'down' | null;
  // Contexto mínimo para o feedback: a pergunta que gerou a resposta, a
  // rota determinística e o chip de origem. A pergunta só sai do aparelho
  // se o usuário optar por enviá-la para revisão (mascarada no backend).
  feedbackContext?: {
    question: string;
    deterministicRoute: string | null;
    chipId: string | null;
    // Só a bolha de erro preenche: rota 'erro' e o motivo de fallback
    // derivado do código do erro (allowlist do backend). Nas respostas
    // normais ficam ausentes e o backend deriva rota/intenção da rota
    // determinística, como na Fase B original.
    routeTaken?: string | null;
    fallbackReason?: string | null;
  } | null;
}

export interface AiCopilotSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApplyOrderDraft?: (draft: AiOrderDraft) => void;
  onOpenOrderDetails?: (order: Order) => void;
}

// ─── Central de Atendimento WhatsApp ──────────────────────────────────────────
export interface WhatsAppMessage {
  id: string;
  chatId: string; // Número normalizado (ex: 5511999999999)
  phone: string;
  customerName?: string;
  customerId?: string;
  sender: 'me' | 'customer';
  text: string;
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';
  timestamp: string;
  evolutionMessageId?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'document' | 'audio';
  sentByUid?: string;
  createdAt?: any;
}

export interface WhatsAppConversation {
  id: string; // phone normalizado
  phone: string;
  customerName: string;
  customerId?: string | null;
  /** Dono registrado da conversa (`whatsapp_chats/<phone>.userId`), como chega do Firestore. */
  userId?: string | null;
  /** Anotado pelo merge da lista: selo de somente-leitura do admin (fase 2). */
  readOnly?: boolean;
  photoUrl?: string | null;
  lastMessageText: string;
  lastMessageTimestamp: string;
  lastMessageSender: 'me' | 'customer';
  unreadCount: number;
  orderCount?: number;
  lastOrderSummary?: string;
  updatedAt?: any;
}

// ─── Integração Alexa (Voice Order Creation) ──────────────────────────────────

export type AlexaEnvironment = 'dev' | 'prod';
export type AlexaConfirmationMode = 'voice_confirm' | 'app_approval';

export interface AlexaBinding {
  id: string;
  uid: string;
  active: boolean;
  environment: string;
  approvedBy?: string;
  approvedByEmail?: string;
  createdAt?: string;
}

export interface AlexaPermission {
  uid: string;
  enabled: boolean;
  mode: AlexaConfirmationMode;
  scope: string;
  approvedBy?: string;
  updatedAt?: string;
}

export interface AlexaDraft {
  id: string;
  uid: string;
  customer: string;
  product: string;
  quantity: number;
  deliveryDate: string;
  price: number;
  pricingMode?: 'unit' | 'total' | null;
  unitPriceCents?: number | null;
  totalPriceCents?: number | null;
  pendingPriceCents?: number | null;
  pendingConflict?: { unitPriceCents: number; totalPriceCents: number } | null;
  pendingField?: 'unitPrice' | 'total' | 'conflict' | string | null;
  notes?: string | null;
  state: 'collecting' | 'awaiting_confirmation' | 'awaiting_app_approval' | 'committed' | 'cancelled' | 'expired';
  revision: number;
  environment: string;
  createdAt?: string;
  expiresAt?: string;
}

export interface AlexaIntegrationStatus {
  environment: AlexaEnvironment;
  isEnabled: boolean;
  allowedSkillIdConfigured: boolean;
  timezone: string;
  userPermission?: AlexaPermission | null;
  /** Permissão do usuário alvo quando consultada por um administrador via targetUid */
  targetPermission?: AlexaPermission | null;
  bindings: AlexaBinding[];
  pendingDrafts: AlexaDraft[];
  recentAudit?: Array<{
    id: string;
    event: string;
    uid?: string | null;
    orderId?: string | null;
    reason?: string | null;
    durationMs?: number;
    success?: boolean;
    timestamp?: string | null;
  }>;
  isAdmin: boolean;
}

// ─── Integração MCP & ChatGPT Actions ─────────────────────────────────────
export interface McpScopeInfo {
  id: string;
  label: string;
  description: string;
  module: string;
  requiresAdmin: boolean;
  defaultGranted: boolean;
}

export interface McpApiKey {
  keyId: string;
  keyPrefix: string;
  keyName: string;
  userId: string;
  userName: string;
  userRole: string;
  enabled: boolean;
  scopes: string[];
  rateLimitPerHour: number;
  createdAt: string | null;
  lastUsedAt: string | null;
  totalCalls: number;
}

export interface McpTeamMember {
  uid: string;
  displayName: string;
  email: string;
  role: string;
  active: boolean;
  mcpAccess: boolean;
  mcpScopes?: string[];
  mcpSessionActive?: boolean;
  lastMcpConnectedAt?: string | null;
}

export interface McpSession {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: number | string | null;
  totalCalls?: number;
  active: boolean;
  revoked?: boolean;
}

export interface McpSettingsStatus {
  success: boolean;
  environment: 'dev' | 'prod';
  globalEnabled: boolean;
  endpointBaseUrl: string;
  openapiUrl: string;
  pluginManifestUrl?: string;
  keys: McpApiKey[];
  sessions?: McpSession[];
  myActiveSession?: McpSession | null;
  hasActiveMcpSession?: boolean;
  availableScopes: McpScopeInfo[];
  teamMembers: McpTeamMember[];
}

export interface CreateMcpKeyParams {
  userId: string;
  keyName: string;
  scopes: string[];
  rateLimitPerHour?: number;
  idempotencyKey: string;
}

export interface CreateMcpKeyResult {
  success: boolean;
  rawKey: string;
  keyId: string;
  keyPrefix: string;
  keyName: string;
  userName: string;
  scopes: string[];
}

export interface McpAuditLog {
  id: string;
  toolName: string;
  keyId: string;
  callerUid: string;
  callerName: string;
  clientProtocol: string;
  executionTimeMs: number;
  success: boolean;
  errorMessage?: string | null;
  orderNumber?: string | null;
  timestamp: string;
}

// ─── Autosserviço de integrações OAuth/MCP ─────────────────────────────────
// Spec: specs/features/mcp-oauth-self-service-integrations/spec.md
// Cliente OAuth vinculado ao usuário: gerado manualmente nesta página
// (origin 'manual') ou registrado dinamicamente pela ferramenta e vinculado
// no primeiro consentimento (origin 'dynamic', RF-16). Sem client secret:
// cliente público com PKCE, como no registro dinâmico.
export type McpOAuthClientOrigin = 'manual' | 'dynamic';
export type McpOAuthClientState = 'active' | 'disabled' | 'expired';

export interface McpOAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  scopes: string[];
  origin: McpOAuthClientOrigin;
  enabled: boolean;
  /** ISO string ou epoch (ms/s), conforme o backend serializar; null se ausente. */
  createdAt: string | number | null;
  /** ISO string ou epoch; 0/null = sem expiração. */
  expiresAt: string | number | null;
  /** Presente na listagem; a criação pode omitir (cliente recém-criado é ativo). */
  state?: McpOAuthClientState;
}

export interface CreateMcpOAuthClientParams {
  clientName: string;
  redirectUri: string;
  scopes: string[];
}

export interface CreateMcpOAuthClientResult {
  success: boolean;
  client: McpOAuthClient;
}

export interface ListMcpOAuthClientsResult {
  success: boolean;
  clients: McpOAuthClient[];
}

export interface DisableMcpOAuthClientResult {
  success: boolean;
  clientId: string;
}
