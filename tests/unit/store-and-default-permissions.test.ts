import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import {
  DEFAULT_USER_PERMISSIONS,
  EMPLOYEE_PERMISSIONS,
  canAccessEmails,
  type Permission,
  type UserProfile,
} from '../../src/app/types';
import {
  canAccessStoreCustomization,
  canAccessStoreModule,
  canAccessStoreOrders,
  canAccessStoreProducts,
  canAccessWhatsApp,
  canCreateOrderGalleryItem,
  canDeleteOrderRecord,
  canDeleteStoreOrders,
  canEditOrderRecord,
} from '../../src/app/utils/userPermissions';
import { canUseMcpScope } from '../../src/app/utils/mcpProfilePermissions';

const require = createRequire(import.meta.url);
const { INVITED_USER_PERMISSIONS } = require('../../functions/users/invitedUserPermissions.js');
const { validateProfileMcpScopes } = require('../../functions/mcp/profilePermissions.js');

describe('Permissões iniciais de novos perfis (Lojinha e Atendimento)', () => {
  it('novos perfis padrão, funcionário e convidado nascem sem acesso à Lojinha Online e ao Atendimento', () => {
    for (const preset of [DEFAULT_USER_PERMISSIONS, EMPLOYEE_PERMISSIONS, INVITED_USER_PERMISSIONS]) {
      expect(preset.store).toBe(false);
      expect(preset.storeProducts).toEqual({ view: false, create: false, edit: false, delete: false });
      expect(preset.whatsapp).toBe(false);
      expect(preset.aiCopilot).toBe(false);
      expect(preset.emails).toEqual({ view: false, create: false, edit: false, delete: false });
      expect(canAccessStoreOrders(preset)).toBe(false);
      expect(canAccessStoreProducts(preset)).toBe(false);
      expect(canAccessStoreCustomization(preset)).toBe(false);
      expect(canAccessStoreModule(preset)).toBe(false);
      expect(canAccessWhatsApp(preset)).toBe(false);
      expect(canAccessEmails(preset, 'view')).toBe(false);
    }
  });

  it('mantém DEFAULT_USER_PERMISSIONS.mcpScopes coerente e sem whatsapp:compose ou store:read', () => {
    expect(DEFAULT_USER_PERMISSIONS.mcpScopes).not.toContain('whatsapp:compose');
    expect(DEFAULT_USER_PERMISSIONS.mcpScopes).not.toContain('store:read');
    expect(() => validateProfileMcpScopes(DEFAULT_USER_PERMISSIONS)).not.toThrow();

    for (const scope of DEFAULT_USER_PERMISSIONS.mcpScopes || []) {
      expect(canUseMcpScope(scope, 'user', DEFAULT_USER_PERMISSIONS)).toBe(true);
    }
  });
});

describe('Helpers de permissão da Lojinha Online e WhatsApp alinhados ao Firestore', () => {
  it('nega pedidos recebidos (/pedidos-lojinha) quando orders.view e storeProducts.view estão ativos, mas store é false', () => {
    const profilePermissions: Permission = {
      ...DEFAULT_USER_PERMISSIONS,
      orders: { view: true, create: true, edit: false, delete: false },
      storeProducts: { view: true, create: false, edit: false, delete: false },
      store: false,
    };

    expect(canAccessStoreOrders(profilePermissions)).toBe(false);
    expect(canAccessStoreCustomization(profilePermissions)).toBe(false);
    expect(canAccessStoreProducts(profilePermissions)).toBe(true);
    expect(canAccessStoreModule(profilePermissions)).toBe(true);
  });

  it('libera pedidos, produtos e personalização da lojinha quando store é true', () => {
    const storeManager: Permission = {
      ...DEFAULT_USER_PERMISSIONS,
      store: true,
      storeProducts: { view: false, create: false, edit: false, delete: false },
    };

    expect(canAccessStoreOrders(storeManager)).toBe(true);
    expect(canAccessStoreProducts(storeManager)).toBe(true);
    expect(canAccessStoreCustomization(storeManager)).toBe(true);
    expect(canAccessStoreModule(storeManager)).toBe(true);
  });

  it('permite entrar na gestão de produtos com edit ou create sem abrir lista para create-only', () => {
    expect(canAccessStoreProducts({ ...DEFAULT_USER_PERMISSIONS, storeProducts: { view: false, create: false, edit: true, delete: false } })).toBe(true);
    expect(canAccessStoreProducts({ ...DEFAULT_USER_PERMISSIONS, storeProducts: { view: false, create: true, edit: false, delete: false } })).toBe(true);
    expect(canAccessStoreProducts({ ...DEFAULT_USER_PERMISSIONS, storeProducts: { view: false, create: false, edit: false, delete: true } })).toBe(false);
  });

  it('não libera personalização da lojinha apenas com settings: true', () => {
    const settingsOnly: Permission = {
      ...DEFAULT_USER_PERMISSIONS,
      settings: true,
      store: false,
    };

    expect(canAccessStoreCustomization(settingsOnly)).toBe(false);
    expect(canAccessStoreOrders(settingsOnly)).toBe(false);
    expect(canAccessStoreModule(settingsOnly)).toBe(false);
  });

  it('alinha exclusão de pedidos da loja ao papel e às permissões granulares', () => {
    expect(canDeleteStoreOrders('admin', DEFAULT_USER_PERMISSIONS)).toBe(true);
    expect(canDeleteStoreOrders('user', { ...DEFAULT_USER_PERMISSIONS, store: true })).toBe(true);
    expect(canDeleteStoreOrders('funcionario', {
      ...DEFAULT_USER_PERMISSIONS,
      store: false,
      storeProducts: { view: true, create: false, edit: false, delete: true },
    })).toBe(true);
    expect(canDeleteStoreOrders('funcionario', {
      ...DEFAULT_USER_PERMISSIONS,
      store: false,
      storeProducts: { view: true, create: false, edit: false, delete: false },
    })).toBe(false);
  });
});

describe('Edição/status e exclusão de pedidos alinhadas às regras do Firestore', () => {
  it('permite edição de status pelo convidado no próprio pedido (orders.edit=true), mantendo exclusão bloqueada (orders.delete=false)', () => {
    const ownOrder = { userId: 'invited-1', assignedTo: '' };
    const otherOrder = { userId: 'other-1', assignedTo: '' };
    expect(INVITED_USER_PERMISSIONS).toEqual(DEFAULT_USER_PERMISSIONS);
    expect(INVITED_USER_PERMISSIONS.orders).toEqual({ view: true, create: true, edit: true, delete: false });
    expect(INVITED_USER_PERMISSIONS.customers).toEqual({ view: true, create: true, edit: true, delete: true });
    expect(DEFAULT_USER_PERMISSIONS.customers).toEqual({ view: true, create: true, edit: true, delete: true });
    expect(INVITED_USER_PERMISSIONS.archivedOrders).toEqual({ view: true, create: true, edit: true, delete: false });
    expect(canEditOrderRecord('user', INVITED_USER_PERMISSIONS, ownOrder, 'invited-1')).toBe(true);
    expect(canEditOrderRecord('user', INVITED_USER_PERMISSIONS, otherOrder, 'invited-1')).toBe(false);
    expect(canDeleteOrderRecord('user', INVITED_USER_PERMISSIONS, ownOrder, 'invited-1')).toBe(false);
  });

  it('permite edição e exclusão para usuário existente apenas quando possui a permissão e é dono ou funcionário atribuído', () => {
    const ownOrder = { userId: 'owner-1', assignedTo: 'staff-1', isArchived: false };
    const archivedOrder = { userId: 'owner-1', assignedTo: 'staff-1', isArchived: true };
    const canEditOnly: Permission = {
      ...DEFAULT_USER_PERMISSIONS,
      orders: { view: true, create: true, edit: true, delete: false },
      archivedOrders: { view: true, create: true, edit: true, delete: false },
    };

    const canEditAndDelete: Permission = {
      ...DEFAULT_USER_PERMISSIONS,
      orders: { view: true, create: true, edit: true, delete: true },
      archivedOrders: { view: true, create: true, edit: true, delete: true },
    };

    expect(canEditOrderRecord('user', canEditOnly, ownOrder, 'owner-1')).toBe(true);
    expect(canEditOrderRecord('user', canEditOnly, ownOrder, 'other-user')).toBe(false);
    expect(canDeleteOrderRecord('user', canEditOnly, ownOrder, 'owner-1')).toBe(false);
    expect(canDeleteOrderRecord('user', canEditAndDelete, ownOrder, 'owner-1')).toBe(true);
    expect(canDeleteOrderRecord('funcionario', canEditAndDelete, ownOrder, 'staff-1')).toBe(true);
    expect(canDeleteOrderRecord('funcionario', DEFAULT_USER_PERMISSIONS, ownOrder, 'other-staff')).toBe(false);
    expect(canDeleteOrderRecord('user', canEditOnly, archivedOrder, 'owner-1')).toBe(false);
    expect(canDeleteOrderRecord('admin', canEditOnly, ownOrder, 'admin-1')).toBe(true);
  });
});

describe('Vínculo automático de anexos de pedidos à Galeria', () => {
  const employee: UserProfile = {
    uid: 'employee',
    email: 'employee@example.invalid',
    displayName: 'Funcionário',
    role: 'funcionario',
    permissions: EMPLOYEE_PERMISSIONS,
    active: true,
    createdAt: '',
    createdBy: 'atelier',
  };

  it('permite o acervo próprio ou do ateliê vinculado, mesmo com convite de outro ateliê', () => {
    const profile = { ...employee, invitedBy: 'partner' };
    expect(canCreateOrderGalleryItem(profile, employee.uid, employee.uid)).toBe(true);
    expect(canCreateOrderGalleryItem(profile, employee.uid, 'atelier')).toBe(true);
    expect(canCreateOrderGalleryItem(profile, employee.uid, 'partner')).toBe(false);
  });

  it('não tenta vincular sem permissão de criação e preserva acesso administrativo', () => {
    const permissions = {
      ...EMPLOYEE_PERMISSIONS,
      gallery: { ...EMPLOYEE_PERMISSIONS.gallery, create: false },
    };
    expect(canCreateOrderGalleryItem({ ...employee, permissions }, employee.uid, 'atelier')).toBe(false);
    expect(canCreateOrderGalleryItem({ ...employee, role: 'admin' }, employee.uid, 'partner')).toBe(true);
  });
});
