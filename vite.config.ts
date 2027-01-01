import { defineConfig } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

export default defineConfig(() => {
  return {
    define: {
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
    },
    plugins: [
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        // Alias @ to the src directory
        '@': path.resolve(__dirname, './src'),
      },
    },

    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api': {
          target: 'https://api.beta.luisices.com.br',
          changeOrigin: true,
        },
      },
    },

    // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
    assetsInclude: ['**/*.svg', '**/*.csv'],

    // Base path: sempre '/' (produção no GitHub Pages, dev no Firebase Hosting)
    base: '/',

    // Copiar 404.html para dist/ durante o build
    publicDir: 'public',
    build: {
      target: 'es2022',
      cssCodeSplit: true,
      minify: 'esbuild',
      // Limite consciente para chunks especializados (ex: Firebase SDK e PDF renderer sob demanda)
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          404: path.resolve(__dirname, '404.html'),
        },
        output: {
          // Vite 8 / rolldown expects manualChunks to be a function.
          manualChunks(id: string) {
            if (id.includes('vite/preload-helper') || id.includes('preload-helper')) {
              return 'vendor-react';
            }
            if (!id.includes('/node_modules/')) return;

            const pkgPath = id.split('/node_modules/')[1];
            if (!pkgPath) return;

            const pkgName = pkgPath.startsWith('@')
              ? pkgPath.split('/').slice(0, 2).join('/')
              : pkgPath.split('/')[0];

            switch (pkgName) {
              // React core e navegação
              case 'react':
              case 'react-dom':
              case 'react-router':
                return 'vendor-react';

              // Componentes UI (Radix)
              case '@radix-ui/react-dialog':
              case '@radix-ui/react-select':
              case '@radix-ui/react-popover':
              case '@radix-ui/react-dropdown-menu':
              case '@radix-ui/react-tabs':
              case '@radix-ui/react-alert-dialog':
                return 'vendor-ui';

              // Firebase separado por serviço: a vitrine pública usa Firestore,
              // enquanto Auth, Storage, RTDB e Functions ficam fora do caminho inicial.
              case 'firebase': {
                const service = pkgPath.split('/')[1];
                if (['app', 'auth', 'database', 'firestore', 'functions', 'storage', 'analytics', 'performance'].includes(service)) {
                  return `vendor-firebase-${service}`;
                }
                return 'vendor-firebase-core';
              }

              // Charting/visualização (carregado apenas em Reports)
              case 'recharts':
                return 'vendor-charts';

              // `cn()` é compartilhado pela UI pública e pelos charts; mantenha clsx
              // fora do chunk de Recharts para que a vitrine não o carregue por tabela.
              case 'clsx':
                return 'vendor-classnames';

              // PDF generation (carregado apenas quando exportar)
              case 'jspdf':
              case 'jspdf-autotable':
              case 'html2canvas':
                return 'vendor-pdf';

              // DOMPurify (segurança)
              case 'dompurify':
                return 'vendor-security';

              // Sentry Observability
              case '@sentry/react':
              case '@sentry/core':
              case '@sentry/browser':
                return 'vendor-sentry';

              default:
                if (pkgName.startsWith('@firebase/')) {
                  const service = pkgName.slice('@firebase/'.length);
                  if (['app', 'component', 'logger', 'util', 'installations', 'installations-compat', 'app-check', 'app-check-compat'].includes(service)) {
                    return 'vendor-firebase-core';
                  }
                  return `vendor-firebase-${service}`;
                }
                return;
            }
          },
        },
      },
    },
  };
});

