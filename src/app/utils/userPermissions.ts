import { DEFAULT_USER_PERMISSIONS, type Permission, type UserRole, type UserProfile } from '../types';

/** Retorna true quando o usuário pode editar o pedido (status/dados/anexos), espelhando `canUpdateOrder` em `firestore.rules`. */
export function canEditOrderRecord(
  role?: UserRole,
  permissions?: Permission | null,
  order?: { userId?: string | null; assignedTo?: string | null } | null,
  currentUid?: string | null,
): boolean {
  if (role === 'admin') return true;
  if (!permissions?.orders?.edit || !order || !currentUid) return false;
  if (order.userId === currentUid) return true;
  return role === 'funcionario' && order.assignedTo === currentUid;
}

/** Espelha o escopo de criação da Galeria para anexos de pedidos. */
export function canCreateOrderGalleryItem(
  profile: UserProfile | null | undefined,
  currentUid: string,
  ownerUid: string,
): boolean {
  if (!profile || profile.active === false) return false;
  if (profile.role === 'admin') return true;

  const gallery = profile.permissions?.gallery;
  const canCreate = typeof gallery === 'boolean' ? gallery : gallery?.create === true;
  if (!canCreate) return false;
  if (ownerUid === currentUid) return true;

  const tenantOwnerId = Object.prototype.hasOwnProperty.call(profile, 'createdBy') ? profile.createdBy : profile.invitedBy;
  return profile.role === 'funcionario' && tenantOwnerId === ownerUid;
}

/** Retorna true quando o usuário pode excluir (soft delete) o pedido, espelhando `hasOrderDeletePermission` e `canUpdateOrder` em `firestore.rules`. */
export function canDeleteOrderRecord(
  role?: UserRole,
  permissions?: Permission | null,
  order?: { userId?: string | null; assignedTo?: string | null; isArchived?: boolean | null } | null,
  currentUid?: string | null,
): boolean {
  if (role === 'admin') return true;
  if (!order || !currentUid) return false;
  const targetPerm = order.isArchived
    ? (permissions?.archivedOrders ?? permissions?.orders)
    : permissions?.orders;
  const hasDelete = typeof targetPerm === 'boolean'
    ? targetPerm
    : Boolean(targetPerm?.delete);
  if (!hasDelete) return false;
  if (order.userId === currentUid) return true;
  return role === 'funcionario' && order.assignedTo === currentUid;
}

/** Retorna true quando o perfil pode acessar e gerenciar pedidos recebidos da lojinha (alinhado a `catalogOrders` em `firestore.rules`). */
export function canAccessStoreOrders(p?: Permission | null): boolean {
  return Boolean(p?.store);
}

/** Retorna true quando o perfil pode excluir pedidos recebidos da lojinha, espelhando `canDeleteCatalogOrders` em `firestore.rules`. */
export function canDeleteStoreOrders(role?: UserRole, p?: Permission | null): boolean {
  return role === 'admin' || Boolean(p?.store || p?.storeProducts?.delete);
}

/** Retorna true quando o perfil pode visualizar produtos da vitrine/lojinha (alinhado a `storeProducts` em `firestore.rules`). */
export function canAccessStoreProducts(p?: Permission | null): boolean {
  return Boolean(p?.storeProducts?.view || p?.storeProducts?.edit || p?.storeProducts?.create || p?.store);
}

/** Retorna true quando o perfil pode personalizar aparência e configurações comerciais da lojinha. */
export function canAccessStoreCustomization(p?: Permission | null): boolean {
  return Boolean(p?.store);
}

/** Retorna true quando o perfil possui qualquer acesso ao grupo Lojinha Online. */
export function canAccessStoreModule(p?: Permission | null): boolean {
  return canAccessStoreOrders(p) || canAccessStoreProducts(p) || canAccessStoreCustomization(p);
}

/** Retorna true quando o perfil possui acesso ao módulo de Atendimento WhatsApp. */
export function canAccessWhatsApp(p?: Permission | null): boolean {
  return Boolean(p?.whatsapp);
}

export function deepClonePermission(p?: Permission | null): Permission {
  const source = p && typeof p === 'object' ? p as unknown as Record<string, any> : {};
  const clone = JSON.parse(JSON.stringify(DEFAULT_USER_PERMISSIONS)) as Record<string, any>;
  const crudKeys = ['orders', 'archivedOrders', 'customers', 'products', 'quotes', 'users', 'emails', 'pricing', 'storeProducts'];
  const booleanKeys = ['dashboard', 'reports', 'exchanges', 'settings', 'store', 'whatsapp', 'aiCopilot', 'superfrete', 'mcpAccess'];

  for (const key of crudKeys) {
    const value = source[key];
    if (typeof value === 'boolean') {
      clone[key] = { view: value, create: value, edit: value, delete: value };
    } else if (value && typeof value === 'object') {
      clone[key] = { ...(clone[key] || {}), ...value };
    }
  }

  if (source.gallery && typeof source.gallery === 'object') {
    clone.gallery = { ...clone.gallery, ...source.gallery };
  }

  for (const key of booleanKeys) {
    const value = source[key];
    if (typeof value === 'boolean') clone[key] = value;
    else if (value && typeof value === 'object' && typeof value.view === 'boolean') clone[key] = value.view;
  }

  delete clone.mcpScopes;
  if (Object.prototype.hasOwnProperty.call(source, 'mcpScopes')) {
    clone.mcpScopes = Array.isArray(source.mcpScopes) ? [...source.mcpScopes] : source.mcpScopes;
  }

  return clone as Permission;
}

