const INVITED_USER_PERMISSIONS = {
  dashboard: true,
  orders: { view: true, create: true, edit: true, delete: false },
  archivedOrders: { view: true, create: true, edit: true, delete: false },
  customers: { view: true, create: true, edit: true, delete: true },
  whatsapp: false,
  aiCopilot: false,
  superfrete: false,
  products: { view: true, create: false, edit: false, delete: false },
  storeProducts: { view: false, create: false, edit: false, delete: false },
  store: false,
  quotes: { view: true, create: true, edit: true, delete: true },
  gallery: { view: true, create: true, edit: true, delete: true },
  exchanges: true,
  reports: false,
  settings: false,
  users: { view: false, create: false, edit: false, delete: false },
  emails: { view: false, create: false, edit: false, delete: false },
  pricing: { view: true, create: true, edit: true, delete: true },
  mcpAccess: true,
  mcpScopes: ['orders:read', 'orders:draft', 'orders:create', 'customers:read', 'pricing:estimate', 'gallery:read'],
};

module.exports = { INVITED_USER_PERMISSIONS };
