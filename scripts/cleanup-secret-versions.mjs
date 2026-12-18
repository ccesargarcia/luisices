#!/usr/bin/env node
/**
 * AUDITORIA SOMENTE LEITURA do espaço das Cloud Functions Gen2.
 * Branch diagnóstica temporária: substitui temporariamente o script de
 * limpeza de secrets para reaproveitar o workflow_dispatch existente
 * (cleanup-secret-versions.yml) sem alterar nenhum workflow.
 * NUNCA apaga nada: --destroy é recusado e só há requisições GET.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--destroy')) {
  console.error('Recusado: esta auditoria é somente leitura e não apaga nada.');
  process.exit(1);
}
const projectId = (args.find((a) => a.startsWith('--project=')) || '').split('=')[1];
const ALLOWED = new Set(['luisices-dev', 'papelaria-dashboard']);
if (!ALLOWED.has(projectId)) {
  console.error(`Projeto não permitido: ${projectId}`);
  process.exit(1);
}
const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (credentialsPath) {
  try {
    const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8'));
    if (parsed.project_id !== projectId) {
      console.error(`Credencial é de ${parsed.project_id}, auditoria pede ${projectId}. Abortando.`);
      process.exit(1);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

// Exports atuais de functions/index.js (develop df9cb65 = main 806416b;
// SuperFrete só existe no dev).
const EXPORTS = [
  'sendAdminPasswordReset','createUserInvitation','validateUserInvitation','completeUserInvitation',
  'sendVerificationEmail','sendPasswordResetEmail','getUserAccountMetadata','recordUserPasswordChange',
  'deleteUser','createUser','updateUser','registerDeviceSession','revokeAllSessions','revokeDeviceSession',
  'repairUserClaims','sendCustomEmail','getEmailUsage','resendReceivingWebhook','cleanupEmailDrafts',
  'sendWhatsAppDirectMessage','deleteWhatsAppMessage','syncWhatsAppChatMessages','getWhatsAppInstanceStatus',
  'markWhatsAppChatRead','ensureWhatsAppConversation','evolutionWhatsAppWebhook','submitPublicCatalogOrder',
  'updateComplexOrder','backfillSalesLedger','createOrder','softDeleteOrder','getPublicCatalogProducts',
  'createOrderTrackingLink','listOrderTrackingLinks','revokeOrderTrackingLink','revokeOrderTrackingLinkById',
  'deleteOrderTrackingLink','deleteOrderTrackingLinksBatch','getPublicOrderTracking','aiAgentChat','getAiUsage',
  'enrichGalleryItemWithAi','enrichStoreProductWithAi','alexaWebhook','approveAlexaPairing','setAlexaPermission',
  'revokeAlexaBinding','toggleGlobalAlexaIntegration','getAlexaIntegrationStatus','approveAlexaDraft',
  'cancelAlexaDraft','getMcpSettingsStatus','createMcpApiKey','updateMcpApiKeyScopes','toggleMcpApiKey',
  'revokeMcpApiKey','toggleGlobalMcp','setUserMcpEligibility','revokeMcpSession','createMcpOAuthClient',
  'listMcpOAuthClients','disableMcpOAuthClient','getMcpAuditLogs','getMcpOpenApiSchema','chatGptToolsEndpoint',
  'galleryMedia',
];
if (projectId === 'luisices-dev') EXPORTS.push('calculateSuperfreteShipping', 'createSuperfreteLabel');
const exportByLower = new Map(EXPORTS.map((n) => [n.toLowerCase(), n]));

const { GoogleAuth } = await import('google-auth-library');
const auth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloud-platform.read-only'],
  ...(credentialsPath ? { keyFile: credentialsPath } : {}),
});
const client = await auth.getClient();
const errors = [];

async function getJson(url, label) {
  try {
    const res = await client.request({ url, method: 'GET' });
    return res.data;
  } catch (err) {
    const status = err?.response?.status || err?.code || 'erro';
    const msg = err?.response?.data?.error?.message || err?.message || String(err);
    errors.push({ label, status, message: String(msg).slice(0, 300) });
    return null;
  }
}
async function listAll(baseUrl, key, label) {
  const items = [];
  let pageToken = '';
  do {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const url = pageToken ? `${baseUrl}${sep}pageToken=${encodeURIComponent(pageToken)}` : baseUrl;
    const data = await getJson(url, label);
    if (!data) break;
    if (Array.isArray(data[key])) items.push(...data[key]);
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return items;
}
const short = (name) => (name || '').split('/').pop();
const digestOf = (image) => {
  const m = String(image || '').match(/@(sha256:[0-9a-f]+)/);
  return m ? m[1] : null;
};
const mb = (bytes) => Math.round((Number(bytes) || 0) / 104857.6) / 10;

// 1) Functions Gen2 implantadas
const functions = await listAll(
  `https://cloudfunctions.googleapis.com/v2/projects/${projectId}/locations/-/functions?pageSize=1000`,
  'functions', 'cloudfunctions.list');
const fnRows = functions.map((f) => ({
  name: short(f.name),
  location: (f.name.match(/locations\/([^/]+)\//) || [])[1] || null,
  state: f.state || null,
  environment: f.environment || null,
  runtime: f.buildConfig?.runtime || null,
  updateTime: f.updateTime || null,
  createTime: f.createTime || null,
  runService: f.serviceConfig?.service ? short(f.serviceConfig.service) : null,
  inCode: exportByLower.has(short(f.name).toLowerCase()),
}));
const regions = [...new Set(['us-central1', ...fnRows.map((f) => f.location).filter(Boolean)])];

// 2) Cloud Run services + revisions por região
const services = [];
const revisions = [];
for (const region of regions) {
  const svcs = await listAll(
    `https://run.googleapis.com/v2/projects/${projectId}/locations/${region}/services?pageSize=1000`,
    'services', `run.services.${region}`);
  for (const s of svcs) {
    const trafficRevisions = (s.trafficStatuses || s.traffic || [])
      .filter((t) => (t.percent || 0) > 0)
      .map((t) => short(t.revision || ''));
    services.push({
      name: short(s.name), region,
      createTime: s.createTime || null, updateTime: s.updateTime || null,
      latestReadyRevision: short(s.latestReadyRevision || ''),
      trafficRevisions,
      image: s.template?.containers?.[0]?.image || null,
      inCode: exportByLower.has(short(s.name).toLowerCase()),
    });
  }
  const revs = await listAll(
    `https://run.googleapis.com/v2/projects/${projectId}/locations/${region}/revisions?pageSize=1000`,
    'revisions', `run.revisions.${region}`);
  for (const r of revs) {
    revisions.push({
      name: short(r.name), region,
      service: short(r.service || ''),
      createTime: r.createTime || null,
      image: r.containers?.[0]?.image || null,
      digest: digestOf(r.containers?.[0]?.image),
    });
  }
}
const trafficRevisionNames = new Set(services.flatMap((s) => s.trafficRevisions));
const latestReadyNames = new Set(services.map((s) => s.latestReadyRevision));
for (const r of revisions) {
  r.servingTraffic = trafficRevisionNames.has(r.name);
  r.latestReady = latestReadyNames.has(r.name);
}
const activeDigests = new Set(revisions.filter((r) => r.servingTraffic || r.latestReady).map((r) => r.digest).filter(Boolean));
const anyRevisionDigests = new Set(revisions.map((r) => r.digest).filter(Boolean));

// 3) Artifact Registry
const arRegions = [...new Set([...regions, 'southamerica-east1', 'us-east1'])];
const repositories = [];
for (const region of arRegions) {
  const repos = await listAll(
    `https://artifactregistry.googleapis.com/v1/projects/${projectId}/locations/${region}/repositories?pageSize=100`,
    'repositories', `artifactregistry.repositories.${region}`);
  for (const repo of repos) {
    const repoShort = short(repo.name);
    const row = {
      name: repoShort, region, format: repo.format || null,
      sizeBytes: Number(repo.sizeBytes) || null,
      createTime: repo.createTime || null, updateTime: repo.updateTime || null,
      cleanupPolicies: repo.cleanupPolicies ? Object.keys(repo.cleanupPolicies) : [],
      cleanupPolicyDryRun: repo.cleanupPolicyDryRun ?? null,
      packages: [],
    };
    if (repo.format === 'DOCKER') {
      const images = await listAll(
        `https://artifactregistry.googleapis.com/v1/${repo.name}/dockerImages?pageSize=1000`,
        'dockerImages', `artifactregistry.dockerImages.${region}.${repoShort}`);
      const byPackage = new Map();
      for (const img of images) {
        // name: projects/p/locations/l/repositories/r/dockerImages/<pkg>@sha256:...
        const tail = decodeURIComponent(String(img.name).split('/dockerImages/')[1] || '');
        const pkg = tail.split('@')[0];
        const digest = digestOf(tail) || digestOf(img.uri);
        if (!byPackage.has(pkg)) byPackage.set(pkg, []);
        byPackage.get(pkg).push({
          digest,
          sizeBytes: Number(img.imageSizeBytes) || 0,
          uploadTime: img.uploadTime || null,
          buildTime: img.buildTime || null,
          tags: img.tags || [],
          referencedByActiveRevision: digest ? activeDigests.has(digest) : false,
          referencedByAnyRevision: digest ? anyRevisionDigests.has(digest) : false,
        });
      }
      for (const [pkg, imgs] of byPackage) {
        imgs.sort((a, b) => Date.parse(b.uploadTime || 0) - Date.parse(a.uploadTime || 0));
        const beyondKeep2 = imgs.slice(2);
        row.packages.push({
          package: pkg,
          inCode: exportByLower.has(pkg.toLowerCase()),
          images: imgs.length,
          sizeBytesSum: imgs.reduce((s, i) => s + i.sizeBytes, 0),
          newestUpload: imgs[0]?.uploadTime || null,
          oldestUpload: imgs[imgs.length - 1]?.uploadTime || null,
          unreferencedImages: imgs.filter((i) => !i.referencedByAnyRevision).length,
          unreferencedBytes: imgs.filter((i) => !i.referencedByAnyRevision).reduce((s, i) => s + i.sizeBytes, 0),
          beyondKeep2Unreferenced: beyondKeep2.filter((i) => !i.referencedByAnyRevision).length,
          beyondKeep2UnreferencedBytes: beyondKeep2.filter((i) => !i.referencedByAnyRevision).reduce((s, i) => s + i.sizeBytes, 0),
          beyondKeep2ReferencedOnlyByOldRevision: beyondKeep2.filter((i) => i.referencedByAnyRevision && !i.referencedByActiveRevision).length,
          imageDetails: imgs,
        });
      }
      row.packages.sort((a, b) => b.sizeBytesSum - a.sizeBytesSum);
    }
    repositories.push(row);
  }
}

// 4) Buckets gcf-sources / artifacts
const bucketList = await getJson(
  `https://storage.googleapis.com/storage/v1/b?project=${projectId}&maxResults=1000&fields=items(name,location,storageClass,timeCreated,updated)`,
  'storage.buckets.list');
const allBuckets = bucketList?.items || [];
const sourceBuckets = [];
for (const b of allBuckets.filter((x) => /gcf-sources|artifacts|cloudfunctions/.test(x.name))) {
  let objects = 0; let bytes = 0; let oldest = null; let newest = null; let pageToken = '';
  do {
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(b.name)}/o?maxResults=1000&fields=items(name,size,timeCreated),nextPageToken${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const data = await getJson(url, `storage.objects.${b.name}`);
    if (!data) break;
    for (const o of data.items || []) {
      objects += 1; bytes += Number(o.size) || 0;
      if (!oldest || o.timeCreated < oldest) oldest = o.timeCreated;
      if (!newest || o.timeCreated > newest) newest = o.timeCreated;
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  sourceBuckets.push({ name: b.name, location: b.location, objects, sizeBytes: bytes, oldest, newest });
}

// 5) Invocações recentes (30 dias) via Cloud Monitoring
async function invocations(metric, labelKey) {
  const end = new Date(); const start = new Date(end.getTime() - 30 * 864e5);
  const params = new URLSearchParams({
    filter: `metric.type="${metric}"`,
    'interval.startTime': start.toISOString(),
    'interval.endTime': end.toISOString(),
    'aggregation.alignmentPeriod': '2592000s',
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    'aggregation.groupByFields': `resource.labels.${labelKey}`,
    view: 'FULL',
  });
  const data = await getJson(
    `https://monitoring.googleapis.com/v3/projects/${projectId}/timeSeries?${params}`,
    `monitoring.${metric}`);
  const out = {};
  for (const ts of data?.timeSeries || []) {
    const name = ts.resource?.labels?.[labelKey];
    const total = (ts.points || []).reduce(
      (s, p) => s + Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0), 0);
    if (name) out[name] = (out[name] || 0) + total;
  }
  return out;
}
const runRequests30d = await invocations('run.googleapis.com/request_count', 'service_name');
const fnExecutions30d = await invocations('cloudfunctions.googleapis.com/function/execution_count', 'function_name');

const deployedLower = new Set(fnRows.map((f) => f.name.toLowerCase()));
const report = {
  projectId,
  generatedAt: new Date().toISOString(),
  exportsInCode: EXPORTS.length,
  functions: {
    deployed: fnRows.length,
    orphansNotInCode: fnRows.filter((f) => !f.inCode),
    exportsNotDeployed: EXPORTS.filter((n) => !deployedLower.has(n.toLowerCase())),
    byRegion: Object.fromEntries(regions.map((r) => [r, fnRows.filter((f) => f.location === r).length])),
    rows: fnRows.sort((a, b) => String(a.updateTime).localeCompare(String(b.updateTime))),
  },
  cloudRun: {
    services: services.length,
    servicesNotInCode: services.filter((s) => !s.inCode).map((s) => s.name),
    revisions: revisions.length,
    revisionsServingTraffic: revisions.filter((r) => r.servingTraffic).length,
    revisionsLatestReady: revisions.filter((r) => r.latestReady).length,
    revisionsOld: revisions.filter((r) => !r.servingTraffic && !r.latestReady).length,
    oldestRevision: revisions.map((r) => r.createTime).filter(Boolean).sort()[0] || null,
    revisionsPerServiceTop: Object.entries(
      revisions.reduce((acc, r) => { acc[r.service] = (acc[r.service] || 0) + 1; return acc; }, {}))
      .sort((a, b) => b[1] - a[1]).slice(0, 15),
  },
  artifactRegistry: repositories.map((r) => ({
    ...r,
    packages: r.packages.map(({ imageDetails, ...p }) => p),
  })),
  sourceBuckets,
  allBucketNames: allBuckets.map((b) => b.name),
  invocations30d: { runRequests30d, fnExecutions30d },
  errors,
};

const arTotal = repositories.reduce((s, r) => s + (r.sizeBytes || 0), 0);
const pkgTotal = repositories.reduce((s, r) => s + r.packages.length, 0);
const imgTotal = repositories.reduce((s, r) => s + r.packages.reduce((x, p) => x + p.images, 0), 0);
const unrefBytes = repositories.reduce((s, r) => s + r.packages.reduce((x, p) => x + p.unreferencedBytes, 0), 0);
const beyondBytes = repositories.reduce((s, r) => s + r.packages.reduce((x, p) => x + p.beyondKeep2UnreferencedBytes, 0), 0);

console.log('='.repeat(70));
console.log(`AUDITORIA READ-ONLY FUNCTIONS — ${projectId} — ${report.generatedAt}`);
console.log(`Exports no código: ${EXPORTS.length} | Functions implantadas: ${fnRows.length} | Órfãs: ${report.functions.orphansNotInCode.length} | Exports não implantados: ${report.functions.exportsNotDeployed.length}`);
console.log(`Cloud Run: ${services.length} serviços | ${revisions.length} revisões (${report.cloudRun.revisionsOld} antigas sem tráfego/latestReady)`);
console.log(`Artifact Registry: ${repositories.length} repositórios | ${pkgTotal} pacotes | ${imgTotal} imagens | sizeBytes total ${mb(arTotal)} MB`);
console.log(`Imagens sem nenhuma revisão referenciando: ${mb(unrefBytes)} MB (soma imageSizeBytes, teto c/ layers compartilhadas)`);
console.log(`Além das 2 mais recentes E sem revisão: ${mb(beyondBytes)} MB`);
for (const r of repositories) {
  console.log(`- ${r.region}/${r.name} (${r.format}) size=${r.sizeBytes == null ? 'n/d' : mb(r.sizeBytes) + ' MB'} pacotes=${r.packages.length} cleanupPolicies=[${r.cleanupPolicies.join(',')}] dryRun=${r.cleanupPolicyDryRun}`);
  for (const p of r.packages.slice(0, 10)) {
    console.log(`    ${p.package}: ${p.images} img, ${mb(p.sizeBytesSum)} MB, última ${p.newestUpload}, sem-revisão ${p.unreferencedImages} (${mb(p.unreferencedBytes)} MB)${p.inCode ? '' : ' [FORA DO CÓDIGO]'}`);
  }
}
for (const b of sourceBuckets) {
  console.log(`Bucket ${b.name}: ${b.objects} objetos, ${mb(b.sizeBytes)} MB, ${b.oldest} → ${b.newest}`);
}
if (errors.length) console.log(`Erros de leitura: ${JSON.stringify(errors)}`);
console.log('---JSON---');
console.log(JSON.stringify(report));
console.log('---ENDJSON---');
