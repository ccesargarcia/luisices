// @refresh reset
import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { authPersistenceReady, db, legacyFirestoreCacheCleanup } from '../lib/firebase';
import { firebaseAuthService } from '../services/firebaseAuthService';
import { firebaseUserService } from '../services/firebaseUserService';
import { UserProfile, ADMIN_PERMISSIONS, DEFAULT_USER_PERMISSIONS, EMPLOYEE_PERMISSIONS } from '../app/types';
import { setUserAnalytics } from '../services/analyticsService';
import { toast } from 'sonner';
import { usePresence } from '../hooks/usePresence';
import { repairClaimsIfNeeded } from '../services/claimsRepairService';
import { retainOnlyUserEmailCache } from '../services/emailBodyCache';
import { clearSessionActivity, startSessionInactivityGuard } from '../services/sessionInactivityService';

interface AuthContextType {
  user: User | null;
  userProfile: UserProfile | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  hasPermission: (check: (p: UserProfile['permissions']) => boolean) => boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName?: string, inviteToken?: string) => Promise<void>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  refreshUserProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser]               = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading]         = useState(true);
  const currentUidRef                 = useRef<string | null>(null);
  const isLoggingInRef                = useRef<boolean>(false);
  const authTransitionRef              = useRef(0);
  const [listenerGeneration, setListenerGeneration] = useState(0);
  const presence = usePresence(user);

  const handleLogout = useCallback(async (clearReg = false, uUid?: string) => {
    authTransitionRef.current += 1;
    currentUidRef.current = null;
    try {
      if (presence.setOffline) {
        await Promise.race([
          presence.setOffline(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500))
        ]);
      }
    } catch (e) {
      console.warn('[AuthContext] Timeout ao ficar offline:', e);
    }
    const uidToClear = uUid || user?.uid;
    if (uidToClear) {
      localStorage.removeItem(`luisices_device_reg_${uidToClear}`);
      clearSessionActivity(uidToClear);
    }
    try {
      localStorage.removeItem('luisices_device_id');
      localStorage.removeItem('luisices_device_last_reg');
      Object.keys(localStorage).forEach(k => {
        if (k.startsWith('luisices_device_reg_')) {
          localStorage.removeItem(k);
        }
      });
      sessionStorage.removeItem('luisices_admin_selected_users');
    } catch (_) {}
    await firebaseAuthService.logout().catch(() => {});
    setUser(null);
    setUserProfile(null);
  }, [presence, user]);

  useEffect(() => {
    let isActive = true;
    let profileUnsub: (() => void) | null = null;
    let deviceUnsub: (() => void) | null = null;
    let inactivityUnsub: (() => void) | null = null;

    let authUnsubscribe: (() => void) | null = null;

    void Promise.all([authPersistenceReady, legacyFirestoreCacheCleanup]).then(() => {
      if (!isActive) return;
      authUnsubscribe = firebaseAuthService.onAuthChange(async (u) => {
      void retainOnlyUserEmailCache(u?.uid || null);
      // Se for o mesmo usuário e os listeners já estiverem ativos, apenas atualiza o objeto user (ex: token refresh).
      // Se os listeners não estiverem ativos (ex: novo login consecutivo), prossegue com a inicialização completa.
      if (currentUidRef.current === u?.uid && profileUnsub) {
        setUser(u);
        return;
      }

      const transition = ++authTransitionRef.current;
      const isCurrentTransition = () => authTransitionRef.current === transition;
      currentUidRef.current = u?.uid || null;

      if (profileUnsub) {
        profileUnsub();
        profileUnsub = null;
      }
      if (deviceUnsub) {
        deviceUnsub();
        deviceUnsub = null;
      }
      if (inactivityUnsub) {
        inactivityUnsub();
        inactivityUnsub = null;
      }

      setLoading(true);
      setUser(u);

      if (u) {
        const isInviteRegistrationFlow =
          typeof window !== 'undefined' &&
          window.location.pathname === '/registrar' &&
          !u.emailVerified;
        if (isInviteRegistrationFlow) {
          setUserProfile(null);
          setLoading(false);
          return;
        }

        let heartbeatTimer: any = null;
        let onlineHandler: (() => void) | null = null;
        let deviceSessionSyncInFlight: Promise<void> | null = null;
        try {
          // Garante que o token de autenticação está válido antes de conectar os listeners do Firestore
          await u.getIdToken();
          if (!isCurrentTransition()) return;

          inactivityUnsub = await startSessionInactivityGuard(
            u.uid,
            (timeoutMinutes) => {
              toast.info(`Sessão encerrada após ${timeoutMinutes} minutos sem atividade.`);
              return handleLogout(true, u.uid);
            },
            isCurrentTransition,
          );
          if (!isCurrentTransition()) {
            inactivityUnsub();
            inactivityUnsub = null;
            return;
          }
          
          let deviceId = localStorage.getItem('luisices_device_id');

          if (!deviceId) {
            deviceId = crypto.randomUUID();
            localStorage.setItem('luisices_device_id', deviceId);
          }

          const syncDeviceSession = async () => {
            if (deviceSessionSyncInFlight) return deviceSessionSyncInFlight;
            const syncPromise = (async () => {
              if (!isCurrentTransition()) return;
              const devId = localStorage.getItem('luisices_device_id') || deviceId;
              if (!devId) return;
              try {
                await firebaseUserService.registerDeviceSession(devId, navigator.userAgent);
                if (!isCurrentTransition()) return;
                localStorage.setItem('luisices_device_last_reg', String(Date.now()));
              } catch (err: any) {
                if (!isCurrentTransition()) return;
                console.warn('[AuthContext] Erro ao sincronizar sessão do dispositivo:', err);
                if (String(err?.message || '').toLowerCase().includes('revogada') && !isLoggingInRef.current) {
                  toast.error('Esta sessão foi revogada remotamente.');
                  localStorage.removeItem('luisices_device_id');
                  localStorage.removeItem('luisices_device_last_reg');
                  handleLogout(true, u.uid);
                }
              }
            })();
            deviceSessionSyncInFlight = syncPromise;
            try {
              await syncPromise;
            } finally {
              if (deviceSessionSyncInFlight === syncPromise) deviceSessionSyncInFlight = null;
            }
          };

          // Sincroniza IP/dispositivo se não sincronizou nos últimos 30 segundos
          const lastReg = Number(localStorage.getItem('luisices_device_last_reg') || '0');
          if (Date.now() - lastReg > 30 * 1000) {
            syncDeviceSession();
          }

          // Atualiza IP imediatamente quando houver reconexão/troca de rede
          onlineHandler = () => {
            syncDeviceSession();
          };
          window.addEventListener('online', onlineHandler);

          // Heartbeat periódico a cada 5 minutos para manter IP e lastActiveAt atualizados
          heartbeatTimer = setInterval(syncDeviceSession, 5 * 60 * 1000);
          
          let initialCheckCompleted = false;
          let deviceWasConfirmedInDb = false;

          const snapUnsub = onSnapshot(
            doc(db, 'userProfiles', u.uid, 'devices', deviceId),
            { includeMetadataChanges: true },
            (snap) => {
              if (!isCurrentTransition()) return;
              // O cache persistente pode conter estado antigo (por exemplo, status
              // "revoked"). Só uma resposta do servidor pode encerrar esta sessão.
              if (snap.metadata.fromCache) return;

              if (snap.exists()) {
                const data = snap.data();
                if (data?.status === 'revoked') {
                  if (!isLoggingInRef.current) {
                    toast.error('Esta sessão foi revogada remotamente.');
                    localStorage.removeItem('luisices_device_id');
                    localStorage.removeItem('luisices_device_last_reg');
                    handleLogout(true, u.uid);
                  }
                  return;
                }
                deviceWasConfirmedInDb = true;
                initialCheckCompleted = true;
              } else {
                // Só encerra a sessão se o dispositivo já estava previamente confirmado no Firestore e foi deletado ativamente por revogação.
                if (deviceWasConfirmedInDb && !isLoggingInRef.current) {
                  toast.error('Esta sessão foi revogada remotamente.');
                  localStorage.removeItem('luisices_device_id');
                  localStorage.removeItem('luisices_device_last_reg');
                  handleLogout(true, u.uid);
                } else if (!initialCheckCompleted) {
                  initialCheckCompleted = true;
                  const lastReg = Number(localStorage.getItem('luisices_device_last_reg') || '0');
                  if (Date.now() - lastReg > 30 * 1000) syncDeviceSession();
                }
              }
            }, (err) => {
              console.warn('[AuthContext] Falha ao verificar sessão do dispositivo:', {
                code: err?.code,
                message: err?.message || String(err),
              });
            }
          );

          deviceUnsub = () => {
            snapUnsub();
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            if (onlineHandler) window.removeEventListener('online', onlineHandler);
          };

        } catch (tokenErr) {
          if (!isCurrentTransition()) return;
          console.warn('[AuthContext] Falha ao renovar token de autenticação inicial (possível offline):', tokenErr);
        }

        // Assina atualizações em tempo real do perfil do usuário diretamente
        profileUnsub = onSnapshot(
          doc(db, 'userProfiles', u.uid),
          { includeMetadataChanges: true },
          async (snap) => {
            if (!isCurrentTransition()) return;
            // Não liberar as rotas nem as consultas de pedidos com um perfil
            // possivelmente desatualizado do cache local. A confirmação do servidor
            // também evita decisões de revogação baseadas em dados antigos.
            if (snap.metadata.fromCache) return;

            if (!snap.exists()) {
              setUserProfile(null);
              setLoading(false);
              toast.error('O perfil desta conta não existe. Entre em contato com o administrador.');
              await handleLogout(true, u.uid);
              return;
            }

            const data = snap.data() as UserProfile;
            if (data.uid && data.uid !== u.uid) {
              console.error('[AuthContext] UID do perfil diverge da conta autenticada:', {
                authenticatedUid: u.uid,
                profileUid: data.uid,
              });
              setUserProfile(null);
              setLoading(false);
              toast.error('Os dados desta conta estão inconsistentes. Entre em contato com o administrador.');
              await handleLogout(true, u.uid);
              return;
            }

            // Se o administrador desativar a conta, efetua logout imediatamente
            if (data.active === false) {
              toast.error('Sua conta foi desativada pelo administrador.');
              handleLogout(true, u.uid);
              setLoading(false);
              return;
            }

            // Se o token for anterior à última revogação no servidor, encerra a sessão
            try {
              const idTokenResult = await u.getIdTokenResult();
              if (!isCurrentTransition()) return;
              const authTime = Math.floor(new Date(idTokenResult.authTime).getTime() / 1000);
              if (!isLoggingInRef.current && data.tokensValidAfterTime && authTime <= data.tokensValidAfterTime) {
                toast.error('Esta sessão foi revogada remotamente.');
                handleLogout(true, u.uid);
                setLoading(false);
                return;
              }

              // Só repara claims com base em um perfil confirmado pelo servidor.
              if (idTokenResult.claims.role !== data.role || idTokenResult.claims.active !== true) {
                try {
                  const repair = await repairClaimsIfNeeded(u, data);
                  if (!isCurrentTransition()) return;
                  if (!repair.synced) console.warn('[AuthContext] Claims ainda pendentes:', repair.status);
                } catch (repairErr) {
                  console.warn('[AuthContext] Falha ao acionar reparo administrativo de claims:', repairErr);
                }
              }
            } catch (claimErr) {
              if (!isCurrentTransition()) return;
              console.warn('[AuthContext] Falha ao verificar/atualizar claims do token:', claimErr);
            }
            if (!isCurrentTransition()) return;

            const fallbackPermissions = data.role === 'admin'
              ? ADMIN_PERMISSIONS
              : data.role === 'funcionario'
                ? EMPLOYEE_PERMISSIONS
                : DEFAULT_USER_PERMISSIONS;

            // Para usuários padrão ('user' e 'funcionario'), respeita mcpAccess habilitado por padrão
            const permissions = data.role === 'admin'
              ? ADMIN_PERMISSIONS
              : data.role === 'user'
                ? {
                    ...DEFAULT_USER_PERMISSIONS,
                    ...(data.permissions || {}),
                    reports: data.permissions?.reports ?? DEFAULT_USER_PERMISSIONS.reports,
                    exchanges: data.permissions?.exchanges ?? DEFAULT_USER_PERMISSIONS.exchanges,
                    settings: data.permissions?.settings ?? DEFAULT_USER_PERMISSIONS.settings,
                    pricing: data.permissions?.pricing ?? DEFAULT_USER_PERMISSIONS.pricing,
                    store: data.permissions?.store ?? DEFAULT_USER_PERMISSIONS.store,
                    whatsapp: data.permissions?.whatsapp ?? DEFAULT_USER_PERMISSIONS.whatsapp ?? false,
                    aiCopilot: data.permissions?.aiCopilot ?? DEFAULT_USER_PERMISSIONS.aiCopilot ?? false,
                    superfrete: data.permissions?.superfrete ?? DEFAULT_USER_PERMISSIONS.superfrete ?? false,
                    mcpAccess: data.permissions?.mcpAccess !== false,
                    orders: {
                      ...DEFAULT_USER_PERMISSIONS.orders,
                      ...(data.permissions?.orders || {}),
                      delete: data.permissions?.orders?.delete ?? DEFAULT_USER_PERMISSIONS.orders.delete,
                    },
                  }
                : {
                    ...fallbackPermissions,
                    ...(data.permissions || {}),
                    mcpAccess: data.permissions?.mcpAccess !== false,
                    store: data.permissions?.store ?? false,
                    pricing: data.permissions?.pricing ?? false,
                    whatsapp: data.permissions?.whatsapp ?? false,
                    aiCopilot: data.permissions?.aiCopilot ?? false,
                    superfrete: data.permissions?.superfrete ?? false,
                  };

            const profile: UserProfile = {
              ...data,
              uid: u.uid,
              active: true,
              permissions,
            };

            setUserProfile(profile);
            setUserAnalytics(u.uid, profile.role);
            setLoading(false);
          },
          (err) => {
            if (!isCurrentTransition()) return;
            console.error('[AuthContext] Falha ao acompanhar o perfil do usuário no Firestore:', {
              code: err?.code,
              message: err?.message || String(err),
            });
            // Uma falha temporária de leitura não significa que o Firebase encerrou
            // a sessão. Preserve um perfil já confirmado para evitar redirecionamento
            // falso para /login; se ainda não houver perfil, ProtectedRoute permite
            // uma nova tentativa sem descartar a identidade autenticada.
            setUserProfile((current) => current?.uid === u.uid ? current : null);
            setLoading(false);
          }
        );
      } else {
        setUserProfile(null);
        setLoading(false);
      }
      });
    }).catch((error) => {
      console.error('[Firebase] Falha ao preparar autenticação segura:', error);
      setLoading(false);
    });

    return () => {
      isActive = false;
      authTransitionRef.current += 1;
      currentUidRef.current = null;
      if (profileUnsub) profileUnsub();
      if (deviceUnsub) deviceUnsub();
      if (inactivityUnsub) inactivityUnsub();
      authUnsubscribe?.();
    };
  }, [listenerGeneration]);

  const login = async (email: string, password: string) => {
    isLoggingInRef.current = true;
    currentUidRef.current = null;
    try {
      localStorage.removeItem('luisices_device_id');
      localStorage.removeItem('luisices_device_last_reg');
    } catch (_) {}

    const newDeviceId = crypto.randomUUID();
    localStorage.setItem('luisices_device_id', newDeviceId);

    try {
      let user = await firebaseAuthService.login(email, password);

      // Garante que o Firestore receba o token de autenticação antes da leitura
      await user.getIdToken(true);

      // Verificar se o usuário possui perfil cadastrado e ativo
      let profile: UserProfile | null = null;
      try {
        profile = await firebaseUserService.getUserProfile(
          user.uid,
          user.email ?? undefined,
          user.displayName ?? undefined
        );
      } catch (err: any) {
        // Se ocorrer colisão temporal de 1 segundo (clock skew) com tokensValidAfterTime de revogação recente,
        // aguarda o próximo segundo (1100ms) e reautentica para garantir auth_time estritamente posterior.
        if (err?.code === 'permission-denied' || String(err?.message || '').toLowerCase().includes('permissions')) {
          await new Promise((r) => setTimeout(r, 1100));
          const reauthUser = await firebaseAuthService.login(email, password);
          await reauthUser.getIdToken(true);
          profile = await firebaseUserService.getUserProfile(
            reauthUser.uid,
            reauthUser.email ?? undefined,
            reauthUser.displayName ?? undefined
          );
          user = reauthUser;
        } else {
          throw err;
        }
      }

      if (!profile) {
        console.warn('[AuthContext] Perfil não encontrado no Firestore para UID:', user.uid);
        await handleLogout(true, user.uid);
        throw new Error('Perfil da conta não encontrado. Entre em contato com o administrador.');
      }

      if (profile.active === false) {
        // Usuário inativo - fazer logout imediato
        await handleLogout(true, user.uid);
        throw new Error('Sua conta foi desativada. Entre em contato com o administrador.');
      }

      // Se o perfil tiver tokensValidAfterTime e o token ainda estiver em colisão temporal,
      // avança o token com novo login sem abortar a sessão
      const idTokenResult = await user.getIdTokenResult();
      const authTime = Math.floor(new Date(idTokenResult.authTime).getTime() / 1000);
      if (profile.tokensValidAfterTime && authTime <= profile.tokensValidAfterTime) {
        await new Promise((r) => setTimeout(r, 1100));
        const reauthUser = await firebaseAuthService.login(email, password);
        await reauthUser.getIdToken(true);
      }

      // Registra a sessão do dispositivo com o novo deviceId imediatamente
      try {
        await firebaseUserService.registerDeviceSession(newDeviceId, navigator.userAgent);
        localStorage.setItem('luisices_device_last_reg', String(Date.now()));
      } catch (regErr) {
        console.warn('[AuthContext] Aviso ao registrar sessão no login:', regErr);
      }
    } finally {
      isLoggingInRef.current = false;
    }
  };

  const register = async (email: string, password: string, displayName?: string, inviteToken?: string) => {
    await firebaseAuthService.register(email, password, displayName, inviteToken);
  };

  const logout = async () => {
    return handleLogout(true);
  };

  const resetPassword = async (email: string) => {
    await firebaseAuthService.resetPassword(email);
  };

  const refreshUserProfile = async () => {
    if (!user) return;
    setLoading(true);
    setUserProfile(null);
    setListenerGeneration((generation) => generation + 1);
  };

  const hasPermission = useCallback(
    (check: (p: UserProfile['permissions']) => boolean): boolean => {
      if (!userProfile || userProfile.active === false) {
        return false;
      }
      if (userProfile.role === 'admin') {
        return true;
      }
      return check(userProfile.permissions);
    },
    [userProfile],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        userProfile,
        loading,
        isAuthenticated: !!user,
        isAdmin: userProfile?.role === 'admin',
        hasPermission,
        login,
        register,
        logout,
        resetPassword,
        refreshUserProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
// trigger deploy
