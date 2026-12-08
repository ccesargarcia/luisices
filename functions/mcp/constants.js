/**
 * Definições de Escopos, Ferramentas e Configurações de Segurança do MCP / ChatGPT - Luisices.
 */

const MCP_SCOPES = {
  ORDERS_READ: {
    id: 'orders:read',
    label: 'Consultar Pedidos & Prazos',
    description: 'Permite consultar a fila de produção, pedidos do dia e status de encomendas.',
    module: 'Pedidos & Produção',
    requiresAdmin: false,
    defaultGranted: true,
  },
  ORDERS_DRAFT: {
    id: 'orders:draft',
    label: 'Criar Rascunhos de Encomendas',
    description: 'Permite extrair dados do cliente e montar rascunhos de pedidos a partir de conversas.',
    module: 'Pedidos & Produção',
    requiresAdmin: false,
    defaultGranted: false,
  },
  ORDERS_CREATE: {
    id: 'orders:create',
    label: 'Criar Pedidos no Sistema',
    description: 'Permite registrar novos pedidos diretamente na fila de produção do ateliê.',
    module: 'Pedidos & Produção',
    requiresAdmin: false,
    defaultGranted: true,
  },
  ORDERS_UPDATE: {
    id: 'orders:update',
    label: 'Editar Pedidos',
    description: 'Permite atualizar dados e valores de pedidos existentes. Não autoriza registrar pagamentos recebidos.',
    module: 'Pedidos & Produção',
    requiresAdmin: false,
    defaultGranted: false,
  },
  CUSTOMERS_READ: {
    id: 'customers:read',
    label: 'Consultar Clientes & Contatos',
    description: 'Permite buscar histórico e telefones de clientes para atendimento.',
    module: 'Clientes',
    requiresAdmin: false,
    defaultGranted: true,
  },
  CUSTOMERS_CREATE: {
    id: 'customers:create',
    label: 'Criar Clientes',
    description: 'Permite cadastrar clientes na base do ateliê.',
    module: 'Clientes',
    requiresAdmin: false,
    defaultGranted: false,
  },
  CUSTOMERS_UPDATE: {
    id: 'customers:update',
    label: 'Editar Clientes',
    description: 'Permite atualizar dados de clientes existentes.',
    module: 'Clientes',
    requiresAdmin: false,
    defaultGranted: false,
  },
  PAYMENTS_READ: {
    id: 'payments:read',
    label: 'Consultar Pagamentos',
    description: 'Permite consultar pagamentos e histórico financeiro de um pedido.',
    module: 'Financeiro de Pedidos',
    requiresAdmin: false,
    defaultGranted: false,
  },
  PAYMENTS_WRITE: {
    id: 'payments:write',
    label: 'Registrar Pagamentos',
    description: 'Permite registrar pagamentos recebidos para um pedido.',
    module: 'Financeiro de Pedidos',
    requiresAdmin: false,
    defaultGranted: false,
  },
  FINANCIAL_READ: {
    id: 'financial:read',
    label: 'Relatórios Financeiros & DRE',
    description: 'Acesso a faturamento realizado, ticket médio e valores a receber.',
    module: 'Financeiro (Sensível)',
    requiresAdmin: true,
    defaultGranted: false,
  },
  TEAM_READ: {
    id: 'team:read',
    label: 'Auditoria & Desempenho da Equipe',
    description: 'Permite auditar pedidos e produtividade de outros colaboradores.',
    module: 'Equipe (Sensível)',
    requiresAdmin: true,
    defaultGranted: false,
  },
  PRICING_ESTIMATE: {
    id: 'pricing:estimate',
    label: 'Calculadora de Precificação',
    description: 'Permite calcular sugestões de preço, insumos e margem de lucro.',
    module: 'Precificação & Orçamentos',
    requiresAdmin: false,
    defaultGranted: true,
  },
  WHATSAPP_COMPOSE: {
    id: 'whatsapp:compose',
    label: 'Gerador de Mensagens WhatsApp',
    description: 'Prepara mensagens para envio (cobrança de saldo, pedido pronto ou aviso).',
    module: 'Atendimento WhatsApp',
    requiresAdmin: false,
    defaultGranted: true,
  },
  GALLERY_READ: {
    id: 'gallery:read',
    label: 'Consultar Portfólio / Acervo',
    description: 'Permite buscar fotos e modelos da galeria de produtos.',
    module: 'Galeria & Portfólio',
    requiresAdmin: false,
    defaultGranted: true,
  },
  SUPPLIES_READ: {
    id: 'supplies:read',
    label: 'Consultar Insumos & Estoque',
    description: 'Permite consultar insumos cadastrados, estoque disponível e custo unitário.',
    module: 'Precificação & Insumos',
    requiresAdmin: false,
    defaultGranted: true,
  },
  PRICING_MODELS_READ: {
    id: 'pricing:models:read',
    label: 'Consultar Modelos & Receitas',
    description: 'Permite consultar modelos/receitas de composição salvas de precificação.',
    module: 'Precificação & Insumos',
    requiresAdmin: false,
    defaultGranted: true,
  },
  PRICING_MODELS_WRITE: {
    id: 'pricing:models:write',
    label: 'Salvar Modelos de Precificação',
    description: 'Permite salvar e atualizar receitas e composições salvas de produtos.',
    module: 'Precificação & Insumos',
    requiresAdmin: false,
    defaultGranted: false,
  },
  QUOTES_READ: {
    id: 'quotes:read',
    label: 'Consultar Orçamentos',
    description: 'Permite consultar e pesquisar orçamentos gerados para clientes.',
    module: 'Orçamentos',
    requiresAdmin: false,
    defaultGranted: true,
  },
  QUOTES_WRITE: {
    id: 'quotes:write',
    label: 'Criar e Gerenciar Orçamentos',
    description: 'Permite gerar e atualizar o status de orçamentos do ateliê.',
    module: 'Orçamentos',
    requiresAdmin: false,
    defaultGranted: true,
  },
  PRODUCTS_READ: { id: 'products:read', label: 'Consultar Produtos Internos', description: 'Permite consultar o catálogo interno de produtos.', module: 'Produtos', requiresAdmin: false, defaultGranted: true },
  PRODUCTS_WRITE: { id: 'products:write', label: 'Criar e Editar Produtos Internos', description: 'Permite cadastrar e atualizar produtos internos.', module: 'Produtos', requiresAdmin: false, defaultGranted: false },
  STORE_WRITE: { id: 'store:write', label: 'Gerenciar Lojinha e Pedidos Recebidos', description: 'Permite cadastrar produtos na vitrine, atualizar pedidos recebidos e iniciar conversões para produção.', module: 'Lojinha Virtual', requiresAdmin: false, defaultGranted: false },
  STORE_READ: {
    id: 'store:read',
    label: 'Consultar Lojinha Virtual',
    description: 'Permite consultar produtos cadastrados na vitrine online.',
    module: 'Lojinha Virtual',
    requiresAdmin: false,
    defaultGranted: true,
  },
};

const TOOL_SCOPE_MAP = {
  query_orders_view: 'orders:read',
  daily_briefing: 'orders:read',
  extract_order_draft: 'orders:draft',
  get_order_form: 'orders:draft',
  get_order_edit_form: 'orders:update',
  create_order: 'orders:create',
  update_order: 'orders:update',
  add_order_item: 'orders:update',
  update_order_status: 'orders:update',
  archive_order: 'orders:update',
  unarchive_order: 'orders:update',
  update_delivery_details: 'orders:update',
  query_order_payments: 'payments:read',
  get_order_payment_form: 'payments:write',
  register_order_payment: 'payments:write',
  query_customers: 'customers:read',
  get_customer_history: 'customers:read',
  query_delivery_schedule: 'orders:read',
  create_customer: 'customers:create',
  update_customer: 'customers:update',
  get_financial_summary: 'financial:read',
  get_user_summary: 'team:read',
  calculate_pricing_estimate: 'pricing:estimate',
  calculate_artisan_pricing: 'pricing:estimate',
  list_supplies: 'supplies:read',
  list_pricing_models: 'pricing:models:read',
  get_pricing_model: 'pricing:models:read',
  save_pricing_model: 'pricing:models:write',
  query_quotes: 'quotes:read',
  get_quote_form: 'quotes:write',
  create_quote: 'quotes:write',
  update_quote: 'quotes:write',
  update_quote_status: 'quotes:write',
  list_store_products: 'store:read',
  list_products: 'products:read',
  create_product: 'products:write',
  update_product: 'products:write',
  create_store_product: 'store:write',
  update_store_product: 'store:write',
  toggle_store_product_status: 'store:write',
  list_catalog_orders: 'store:read',
  update_catalog_order_status: 'store:write',
  convert_catalog_order_to_order: 'store:write',
  generate_whatsapp_message: 'whatsapp:compose',
  search_gallery_portfolio: 'gallery:read',
};

const TOOL_ACCEPTED_SCOPES_MAP = {
  get_order_form: ['orders:create', 'orders:draft'],
};

function getAcceptedToolScopes(toolName) {
  if (Object.prototype.hasOwnProperty.call(TOOL_ACCEPTED_SCOPES_MAP, toolName)) {
    return TOOL_ACCEPTED_SCOPES_MAP[toolName];
  }
  const primaryScope = TOOL_SCOPE_MAP[toolName];
  return primaryScope ? [primaryScope] : [];
}

const COLLECTIONS = {
  SETTINGS: 'integrationSettings',
  SETTINGS_DOC_MCP: 'mcp',
  KEYS: 'mcpApiKeys',
  USERS: 'userProfiles',
};

const CACHE_TTL_MS = {
  KEY: 15 * 1000, // 15 segundos de cache em memória para rajadas de chamadas consecutivas
  SETTINGS: 15 * 1000, // 15 segundos para configurações globais
};

const DEFAULT_RATE_LIMIT_PER_HOUR = 60;

module.exports = {
  MCP_SCOPES,
  TOOL_SCOPE_MAP,
  TOOL_ACCEPTED_SCOPES_MAP,
  getAcceptedToolScopes,
  COLLECTIONS,
  CACHE_TTL_MS,
  DEFAULT_RATE_LIMIT_PER_HOUR,
};
