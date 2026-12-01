import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import {
  DEFAULT_USER_PERMISSIONS,
  EMPLOYEE_PERMISSIONS,
  canAccessEmails,
  type Permission,
} from '../../src/app/types';
import {
  canAccessStoreCustomization,
  canAccessStoreModule,
  canAccessStoreOrders,
  canAccessStoreProducts,
  canAccessWhatsApp,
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
});
