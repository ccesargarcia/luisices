import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDirectory = path.join(repositoryRoot, 'dist');
const deploymentDirectory = path.join(repositoryRoot, '.vercel-dev-output');
const vercelDirectory = path.join(deploymentDirectory, '.vercel');
const outputDirectory = path.join(vercelDirectory, 'output');
const staticDirectory = path.join(outputDirectory, 'static');
const projectId = process.env.VERCEL_PROJECT_ID;
const orgId = process.env.VERCEL_ORG_ID;

if (!projectId || !/^prj_[A-Za-z0-9]+$/.test(projectId)) {
  throw new Error('VERCEL_PROJECT_ID ausente ou inválido.');
}
if (!orgId || !/^team_[A-Za-z0-9]+$/.test(orgId)) {
  throw new Error('VERCEL_ORG_ID ausente ou inválido.');
}

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(staticDirectory, { recursive: true });
await cp(buildDirectory, staticDirectory, { recursive: true });

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  Vary: 'Accept',
  'X-DNS-Prefetch-Control': 'on',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
};

const outputConfig = {
  version: 3,
  routes: [
    { src: '/(.*)', headers: securityHeaders, continue: true },
    {
      src: '/assets/(.*)',
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
      continue: true,
    },
    {
      src: '/(sw\\.js|workbox-.*\\.js|index\\.html)',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      continue: true,
    },
    { handle: 'filesystem' },
    { src: '^/(api|mcp|oauth|tools|\\.well-known)(/.*)?$', status: 404 },
    { src: '^/(.*)$', dest: '/index.html' },
  ],
};

await writeFile(
  path.join(outputDirectory, 'config.json'),
  `${JSON.stringify(outputConfig, null, 2)}\n`,
);
await writeFile(
  path.join(vercelDirectory, 'project.json'),
  `${JSON.stringify({ projectId, orgId }, null, 2)}\n`,
);

console.log(`Build estático preparado em ${path.relative(repositoryRoot, deploymentDirectory)}.`);
console.log('A saída contém somente arquivos de frontend; rotas de API e MCP não são publicadas neste projeto.');
