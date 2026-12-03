import { lazy, Suspense } from 'react';
import { RouterProvider } from 'react-router';
import { router, isStoreRoute } from './routes';
import { ThemeProvider } from './components/common/ThemeProvider';
import { Toaster } from './components/ui/sonner';
import { isVercelFrontendHost } from './utils/betaHost';

const THEME_OPTIONS = ['light', 'dark', 'system', 'deep-ocean', 'forest-glow', 'sunset-amber'];
const AuthProvider = lazy(() => import('../contexts/AuthContext').then((module) => ({ default: module.AuthProvider })));
const VercelBetaTelemetry = lazy(() => import('./VercelBetaTelemetry'));

function BetaTelemetryForHost() {
  if (!isVercelFrontendHost()) return null;
  return <Suspense fallback={null}><VercelBetaTelemetry /></Suspense>;
}

function App() {
  // A vitrine pública não deve carregar providers administrativos nem listeners de sessão.
  if (isStoreRoute()) {
    return (
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem themes={THEME_OPTIONS}>
        <RouterProvider router={router} />
        <Toaster richColors closeButton position="top-right" />
        <BetaTelemetryForHost />
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem themes={THEME_OPTIONS}>
      <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </Suspense>
      <Toaster richColors closeButton position="top-right" />
      <BetaTelemetryForHost />
    </ThemeProvider>
  );
}

export default App;
