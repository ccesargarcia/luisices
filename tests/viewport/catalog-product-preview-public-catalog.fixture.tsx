import React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import PublicCatalog from '../../src/app/pages/PublicCatalog';
import '../../src/styles/index.css';

// Serve the real PublicCatalog under its production route pair without booting
// the authenticated application shell. Playwright stubs only the public API.
const requestedBase = new URLSearchParams(window.location.search).get('base');
const basePath = requestedBase === 'catalogo' ? '/catalogo' : requestedBase === 'root' ? '/' : '/loja';
window.history.replaceState(window.history.state, '', basePath);

const router = createBrowserRouter([
  { path: '/loja', element: <PublicCatalog /> },
  { path: '/loja/:productSlug', element: <PublicCatalog /> },
  { path: '/catalogo', element: <PublicCatalog /> },
  { path: '/catalogo/:productSlug', element: <PublicCatalog /> },
  { path: '/', element: <PublicCatalog /> },
  { path: '/:productSlug', element: <PublicCatalog /> },
]);

createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
