import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';
import { canAccessPricing, canAccessArchivedOrders, canAccessEmails, UserProfile } from './types';
import {
  canAccessStoreCustomization,
  canAccessStoreOrders,
  canAccessStoreProducts,
  canAccessWhatsApp,
} from './utils/userPermissions';

/**
 * Carregador lazy resiliente a falhas de rede e descompasso de chunks pós-deploy.
 *
 * Mecanismo de Garantia Quádrupla:
 * 1. Resolução segura de componente: suporte transparente a named export (`m[name]`) e default export (`m.default`).
 * 2. Retry em memória (800ms) para oscilações temporárias de conexão.
 * 3. Auto-recuperação (Auto-Reload Inteligente): caso o chunk tenha sido removido do servidor
 *    por um deploy recente ou o script retorne inválido/indefinido, limpa cache/storage e recarrega
 *    a página suavemente (com flag em sessionStorage para prevenção estrita de loops).
 * 4. Fallback final amigável com ErrorBoundary para o usuário se o reload não resolver.
 */
const CHUNK_RELOAD_KEY = 'luisices_chunk_auto_reload_attempted';

const ProtectedRoute = lazyWithRetry(() => import('./components/ProtectedRoute'), 'ProtectedRoute');
const PermissionRoute = lazyWithRetry(() => import('./components/PermissionRoute'), 'PermissionRoute');
const RouteErrorBoundary = lazyWithRetry(() => import('./components/ErrorBoundary'), 'ErrorBoundary');

function isChunkOrStaleDeployError(err: unknown): boolean {
  if (!err) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('dynamically imported module') ||
    msg.includes('failed to fetch') ||
    msg.includes('loading chunk') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('cannot read properties of undefined') ||
    msg.includes('unexpected token') ||
    msg.includes('is not a valid javascript mime type') ||
    msg.includes('módulo') ||
    msg.includes('indefinido') ||
    msg.includes('não encontrado') ||
    msg.includes('falha de carregamento') ||
    msg.includes('failed to load')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<any>,
  componentName?: string
) {
  return lazy(async () => {
    const resolveComponent = (m: any): { default: T } => {
      if (!m) {
        throw new Error(
          `Falha de carregamento: módulo '${componentName || 'componente'}' é nulo ou indefinido`
        );
      }
      const resolved = (componentName && m[componentName]) || m.default || m;
      if (!resolved || (typeof resolved !== 'function' && typeof resolved !== 'object')) {
        throw new Error(
          `Componente '${componentName || 'default'}' não encontrado no módulo carregado`
        );
      }
      return { default: resolved as T };
    };

    try {
      const module = await importer();
      // Resetar flag de reload ao carregar com sucesso
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      }
      return resolveComponent(module);
    } catch (firstError) {
      console.warn('[lazyWithRetry] Falha na 1ª tentativa do chunk, retentando...', firstError);
      await new Promise((resolve) => setTimeout(resolve, 800));

      try {
        const module = await importer();
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem(CHUNK_RELOAD_KEY);
        }
        return resolveComponent(module);
      } catch (secondError) {
        console.error('[lazyWithRetry] Falha na 2ª tentativa do chunk:', secondError);

        // Se estiver no navegador e o erro for de descompasso de chunk/deploy, executa auto-recuperação
        if (typeof window !== 'undefined' && isChunkOrStaleDeployError(secondError)) {
          const hasReloaded = sessionStorage.getItem(CHUNK_RELOAD_KEY);
          if (!hasReloaded) {
            sessionStorage.setItem(CHUNK_RELOAD_KEY, 'true');
            console.info('[lazyWithRetry] Detectada nova versão do sistema. Atualizando automaticamente...');

            // Limpa Service Worker e Caches antes do reload para garantir versão fresca
            try {
              if ('caches' in window) {
                const keys = await caches.keys();
                await Promise.all(keys.map((k) => caches.delete(k)));
              }
            } catch {
              // Ignore cache cleanup errors on reload
            }

            window.location.reload();
            // Retorna promessa que não resolve enquanto a página descarrega
            return new Promise<{ default: T }>(() => {});
          }
        }

        // Se já houve auto-reload e mesmo assim falhou, repassa para o ErrorBoundary
        throw secondError;
      }
    }
  });
}

// Páginas carregadas sob demanda com proteção e resolução segura (named ou default export)
const Dashboard          = lazyWithRetry(() => import('./pages/Dashboard'), 'Dashboard');
const WeeklyCalendar     = lazyWithRetry(() => import('./pages/WeeklyCalendar'), 'WeeklyCalendar');
const Customers          = lazyWithRetry(() => import('./pages/Customers'), 'Customers');
const Reports            = lazyWithRetry(() => import('./pages/Reports'), 'Reports');
const Settings           = lazyWithRetry(() => import('./pages/Settings'), 'Settings');
const Quotes             = lazyWithRetry(() => import('./pages/Quotes'), 'Quotes');
const Products           = lazyWithRetry(() => import('./pages/Products'), 'Products');
const Gallery            = lazyWithRetry(() => import('./pages/Gallery'), 'Gallery');
const Exchanges          = lazyWithRetry(() => import('./pages/Exchanges'), 'Exchanges');
const Users              = lazyWithRetry(() => import('./pages/Users'), 'Users');
const HelpCenter         = lazyWithRetry(() => import('./pages/HelpCenter'), 'HelpCenter');
const Emails             = lazyWithRetry(() => import('./pages/Emails'), 'Emails');
const PublicTrackingLinks = lazyWithRetry(() => import('./pages/PublicTrackingLinks'), 'PublicTrackingLinks');
const Pricing            = lazyWithRetry(() => import('./pages/Pricing'), 'Pricing');
const FixNegativeValues  = lazyWithRetry(() => import('./pages/FixNegativeValues'));
const PublicCatalog      = lazyWithRetry(() => import('./pages/PublicCatalog'), 'PublicCatalog');
const StoreCustomization = lazyWithRetry(() => import('./pages/StoreCustomization'), 'StoreCustomization');
const StoreProducts      = lazyWithRetry(() => import('./pages/StoreProducts'), 'StoreProducts');
const StoreOrders        = lazyWithRetry(() => import('./pages/StoreOrders'), 'StoreOrders');
const WhatsAppChat       = lazyWithRetry(() => import('./pages/WhatsAppChat'), 'WhatsAppChat');
const ArchivedOrders     = lazyWithRetry(() => import('./pages/ArchivedOrders'), 'ArchivedOrders');
const ArtisanPricingPage = lazyWithRetry(() => import('./pages/ArtisanPricingPage'), 'ArtisanPricingPage');
const ApiDocs            = lazyWithRetry(() => import('./pages/ApiDocs'), 'ApiDocs');
const PublicOrderTracking = lazyWithRetry(() => import('./pages/PublicOrderTracking'), 'PublicOrderTracking');
const Layout              = lazyWithRetry(() => import('./pages/Layout'), 'Layout');
const Login               = lazyWithRetry(() => import('./pages/Login'), 'Login');
const Register            = lazyWithRetry(() => import('./pages/Register'), 'Register');
const ResetPassword       = lazyWithRetry(() => import('./pages/ResetPassword'), 'ResetPassword');
const AuthAction          = lazyWithRetry(() => import('./pages/AuthAction'), 'AuthAction');
const OAuthConsent        = lazyWithRetry(() => import('./pages/OAuthConsent'), 'OAuthConsent');
const OrdersProvider      = lazyWithRetry(() => import('../contexts/OrdersContext'), 'OrdersProvider');
const CustomersProvider   = lazyWithRetry(() => import('../contexts/CustomersContext'), 'CustomersProvider');
const UserSettingsProvider = lazyWithRetry(() => import('../contexts/UserSettingsContext'), 'UserSettingsProvider');

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-96">
      <Loader2 className="size-8 animate-spin text-muted-foreground" />
    </div>
  );
}

function Lazy({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>;
}

function LazyRouteErrorBoundary() {
  return <Lazy><RouteErrorBoundary /></Lazy>;
}

// Configurar basename para GitHub Pages
// Em desenvolvimento: '' (vazio)
// Em produção (GitHub Pages): '/luisices/' ou o nome do seu repositório
const basename = import.meta.env.BASE_URL || '/';

// Detecção de subdomínio de catálogo/loja (ex: loja.dev.luisices.com.br, catalogo.dev.luisices.com.br, etc.)
// Também aceita parâmetro ?view=loja ou ?view=catalog para testes locais ou de desenvolvimento
export const isCatalogSubdomain = typeof window !== 'undefined' && (() => {
  const host = window.location.hostname.toLowerCase();
  const view = (new URLSearchParams(window.location.search).get('view') || '').toLowerCase();
  return (
    host.startsWith('loja.') ||
    host.startsWith('lojinha.') ||
    host.startsWith('catalogo.') ||
    host.startsWith('catalog.') ||
    ['loja', 'lojinha', 'catalog', 'catalogo'].includes(view)
  );
})();

export function isStoreRoute(): boolean {
  if (typeof window === 'undefined') return false;
  if (isCatalogSubdomain) return true;
  const path = window.location.pathname.toLowerCase();
  return (
    path === '/loja' ||
    path.startsWith('/loja/') ||
    path === '/lojinha' ||
    path.startsWith('/lojinha/') ||
    path === '/catalogo' ||
    path.startsWith('/catalogo/') ||
    path === '/catalog' ||
    path.startsWith('/catalog/')
  );
}




export const router = isCatalogSubdomain
  ? createBrowserRouter([
      {
        path: '/',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/login',
        element: <Navigate to="/" replace />,
      },
      {
        path: '*',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
    ], { basename })
  : createBrowserRouter([
      {
        path: '/acompanhar/:token',
        element: <Lazy><PublicOrderTracking /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/login',
        element: <Lazy><Login /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/registrar',
        element: <Lazy><Register /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/recuperar-senha',
        element: <Lazy><ResetPassword /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/action',
        element: <Lazy><AuthAction /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/oauth-consent',
        element: <Lazy><OAuthConsent /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/loja',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/loja/:productSlug',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/lojinha',
        element: <Navigate to="/loja" replace />,
      },
      {
        path: '/catalogo',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/catalogo/:productSlug',
        element: <Lazy><PublicCatalog /></Lazy>,
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/catalog',
        element: <Navigate to="/loja" replace />,
      },
      {
        path: '/agenda/janela',
        element: (
          <ProtectedRoute>
            <Lazy>
              <UserSettingsProvider>
                <OrdersProvider>
                  <CustomersProvider>
                    <PermissionRoute check={(p: UserProfile['permissions']) => p.orders?.view ?? false}>
                      <div className="min-h-screen bg-background text-foreground p-3 sm:p-5">
                        <WeeklyCalendar standalone />
                      </div>
                    </PermissionRoute>
                  </CustomersProvider>
                </OrdersProvider>
              </UserSettingsProvider>
            </Lazy>
          </ProtectedRoute>
        ),
        errorElement: <LazyRouteErrorBoundary />,
      },
      {
        path: '/',
        element: (
          <ProtectedRoute>
            <Lazy>
              <UserSettingsProvider>
                <OrdersProvider>
                  <CustomersProvider>
                    <Layout />
                  </CustomersProvider>
                </OrdersProvider>
              </UserSettingsProvider>
            </Lazy>
          </ProtectedRoute>
        ),
        errorElement: <LazyRouteErrorBoundary />,
    children: [
      {
        index: true,
        element: <Navigate to="/dashboard" replace />,
      },
      {
        path: 'dashboard',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.dashboard}><Dashboard /></PermissionRoute></Lazy>,
      },
      {
        path: 'pedidos-arquivados',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessArchivedOrders(p, 'view')}><ArchivedOrders /></PermissionRoute></Lazy>,
      },
      {
        path: 'arquivados',
        element: <Navigate to="/pedidos-arquivados" replace />,
      },
      {
        path: 'agenda',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.orders?.view ?? false}><WeeklyCalendar /></PermissionRoute></Lazy>,
      },
      {
        path: 'clientes',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.customers?.view ?? false}><Customers /></PermissionRoute></Lazy>,
      },
      {
        path: 'whatsapp',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessWhatsApp(p)}><WhatsAppChat /></PermissionRoute></Lazy>,
      },
      {
        path: 'chat-whatsapp',
        element: <Navigate to="/whatsapp" replace />,
      },
      {
        path: 'relatorios',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => Boolean(p?.reports)}><Reports /></PermissionRoute></Lazy>,
      },
      {
        path: 'orcamentos',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.quotes?.view ?? false}><Quotes /></PermissionRoute></Lazy>,
      },
      {
        path: 'produtos',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.products?.view ?? false}><Products /></PermissionRoute></Lazy>,
      },
      {
        path: 'precificacao',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessPricing(p, 'view')}><Pricing /></PermissionRoute></Lazy>,
      },
      {
        path: 'calculadora-insumos',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessPricing(p, 'view')}><ArtisanPricingPage /></PermissionRoute></Lazy>,
      },
      {
        path: 'estoque-insumos',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessPricing(p, 'view')}><ArtisanPricingPage /></PermissionRoute></Lazy>,
      },
      {
        path: 'calculadora-precos',
        element: <Navigate to="/calculadora-insumos" replace />,
      },
      {
        path: 'galeria',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.gallery?.view ?? false}><Gallery /></PermissionRoute></Lazy>,
      },
      {
        path: 'permutas',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => Boolean(p?.exchanges)}><Exchanges /></PermissionRoute></Lazy>,
      },
      {
        path: 'configuracoes',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => Boolean(p?.settings)}><Settings /></PermissionRoute></Lazy>,
      },
      {
        path: 'personalizar-lojinha',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessStoreCustomization(p)}><StoreCustomization /></PermissionRoute></Lazy>,
      },
      {
        path: 'produtos-lojinha',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessStoreProducts(p)}><StoreProducts /></PermissionRoute></Lazy>,
      },
      {
        path: 'pedidos-lojinha',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessStoreOrders(p)}><StoreOrders /></PermissionRoute></Lazy>,
      },
      {
        path: 'lojinha/pedidos',
        element: <Navigate to="/pedidos-lojinha" replace />,
      },
      {
        path: 'lojinha/produtos',
        element: <Navigate to="/produtos-lojinha" replace />,
      },
      {
        path: 'settings',  // Alias em inglês
        element: <Navigate to="/configuracoes" replace />,
      },
      {
        path: 'usuarios',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.users?.view ?? false}><Users /></PermissionRoute></Lazy>,
      },
      {
        path: 'emails',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => canAccessEmails(p, 'view')}><Emails /></PermissionRoute></Lazy>,
      },
      {
        path: 'links-acompanhamento',
        element: <Lazy><PermissionRoute check={(p: UserProfile['permissions']) => p.orders?.view ?? false}><PublicTrackingLinks /></PermissionRoute></Lazy>,
      },
      {
        path: 'ajuda',
        element: <Lazy><HelpCenter /></Lazy>,
      },
      {
        path: 'corrigir-valores',
        element: <Lazy><ProtectedRoute adminOnly><FixNegativeValues /></ProtectedRoute></Lazy>,
      },
      {
        path: 'api-docs',
        element: <Lazy><ProtectedRoute><ApiDocs /></ProtectedRoute></Lazy>,
      },
      {
        path: 'docs',
        element: <Navigate to="/api-docs" replace />,
      },
      {
        path: 'swagger',
        element: <Navigate to="/api-docs" replace />,
      },
    ],
  },
  {
    path: '*',
    element: <Navigate to="/" replace />,
  },
], {
  basename,
});
