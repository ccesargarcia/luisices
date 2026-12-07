import type { Permission, UserRole } from '../types';

export interface BuildUserUpdatePayloadParams {
  targetUid: string;
  currentUserUid?: string | null;
  displayName: string;
  role: UserRole;
  permissions: Permission;
  active?: boolean;
}

export interface UserUpdatePayload {
  displayName: string;
  permissions: Permission;
  role?: UserRole;
  active?: boolean;
}

/**
 * Monta o payload de atualização enviado para `updateUser`.
 * Ao editar o próprio perfil (`targetUid === currentUserUid`), omite `role` e `active`
 * para não acionar a trava administrativa do servidor e permitir atualizar nome e permissões (incluindo MCP).
 */
export function buildUserUpdatePayload({
  targetUid,
  currentUserUid,
  displayName,
  role,
  permissions,
  active,
}: BuildUserUpdatePayloadParams): UserUpdatePayload {
  const isEditingSelf = Boolean(currentUserUid && targetUid === currentUserUid);
  if (isEditingSelf) {
    return {
      displayName,
      permissions,
    };
  }

  return {
    displayName,
    role,
    permissions,
    ...(active !== undefined ? { active } : {}),
  };
}
