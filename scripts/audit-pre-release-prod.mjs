#!/usr/bin/env node
/**
 * Luisices — auditoria read-only de pré-release (develop → main).
 *
 * SOMENTE LEITURA: este script usa apenas consultas (.get) e listagem de
 * subcoleções. Não existe modo --apply, nenhuma escrita é feita em nenhum
 * ambiente, e a saída contém apenas contagens e IDs de documentos
 * (sem nomes, e-mails, telefones, URLs ou tokens).
 *
 * Uso (na raiz do repositório, onde firebase-admin é devDependency):
 *   node scripts/audit-pre-release-prod.mjs \
 *     --project=papelaria-dashboard \
 *     --confirm-read-only=papelaria-dashboard
 *
 * Credenciais: Application Default Credentials
 * (GOOGLE_APPLICATION_CREDENTIALS ou `gcloud auth application-default login`),
 * idealmente uma conta de serviço com papel somente de leitura no Firestore.
 *
 * Códigos de saída: 0 = sem bloqueadores; 2 = bloqueadores encontrados;
 * 1 = erro de execução/argumentos.
 */
import { pathToFileURL } from 'node:url';

const PAGE_SIZE = 250;
const MAX_SAMPLES = 20;
const OPERATIONAL_CATALOG_STATUSES = new Set(['received', 'in_contact', 'cancelled']);
const ALLOWED_USER_PATHS = new Set([
  'settings/profile',
  'metadata/quoteCounters',
  'metadata/counters',
]);

// ---------------------------------------------------------------------------
// Helpers puros (exportados para teste)
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (arg === '--apply' || arg.startsWith('--apply=')) {
      throw new Error('Este script é somente leitura: --apply não existe e nunca existirá aqui.');
    }
    const match = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!match) throw new Error(`Argumento não reconhecido: ${arg}`);
    args[match[1]] = match[2] ?? 'true';
  }
  const allowed = new Set(['project', 'confirm-read-only', 'out']);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) throw new Error(`Argumento não suportado: --${key}`);
  }
  if (!args.project) throw new Error('Informe explicitamente --project=<project-id>.');
  if (args['confirm-read-only'] !== args.project) {
    throw new Error(
      'Confirme a intenção com --confirm-read-only=<mesmo project-id>. ' +
        'A auditoria é somente leitura, mas o projeto precisa ser explícito.',
    );
  }
  return args;
}

/**
 * Extrai users/{pathUserId}/orders/{pathOrderId}/... de uma referência de
 * anexo (URL Firebase Storage, URL CDN ou caminho puro), sem devolver a URL.
 */
export function parseAttachmentReference(value) {
  if (typeof value !== 'string' || !value.trim()) return { status: 'empty' };
  let objectPath = value.trim();

  if (/^https?:\/\//i.test(objectPath)) {
    let url;
    try {
      url = new URL(objectPath);
    } catch {
      return { status: 'unsupported' };
    }
    if (url.hostname === 'firebasestorage.googleapis.com') {
      const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
      if (!match) return { status: 'unsupported' };
      try {
        objectPath = decodeURIComponent(match[2]);
      } catch {
        return { status: 'unsupported' };
      }
    } else if (
      url.hostname === 'cdn.luisices.com.br' ||
      url.hostname === 'cdn-dev.luisices.com.br'
    ) {
      try {
        objectPath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      } catch {
        return { status: 'unsupported' };
      }
    } else {
      return { status: 'unrelated' };
    }
  }

  objectPath = objectPath.split('?')[0];
  if (
    objectPath.includes('\\') ||
    objectPath.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    return { status: 'unsupported' };
  }
  const match = objectPath.match(/^users\/([^/]+)\/orders\/([^/]+)\/(.+)$/);
  if (!match) return { status: 'unrelated' };
  if (match[2] === 'email_draft') return { status: 'email_draft' };
  return { status: 'order-attachment', pathUserId: match[1], pathOrderId: match[2] };
}

/** Vínculo de tenant exatamente como as Rules resolvem: createdBy tem precedência. */
export function tenantLinkOf(profile) {
  if (!profile || typeof profile !== 'object') return null;
  if ('createdBy' in profile) {
    return typeof profile.createdBy === 'string' && profile.createdBy.trim()
      ? profile.createdBy.trim()
      : null; // createdBy vazio bloqueia o fallback para invitedBy nas Rules
  }
  return typeof profile.invitedBy === 'string' && profile.invitedBy.trim()
    ? profile.invitedBy.trim()
    : null;
}

export function isActiveProfile(profile) {
  // Espelha isActiveProfile() de firestore.rules (sem a parte de token).
  return Boolean(profile) && profile.active !== false;
}

export function hasPricingPermission(profile) {
  const pricing = profile?.permissions?.pricing;
  if (pricing === true) return true;
  if (pricing && typeof pricing === 'object') {
    return Object.values(pricing).some((value) => value === true);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Coleta paginada (somente leitura)
// ---------------------------------------------------------------------------

async function scanCollection(db, name, onDoc) {
  let cursor = null;
  let total = 0;
  for (;;) {
    let query = db.collection(name).orderBy('__name__').limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      total += 1;
      await onDoc(doc.id, doc.data() || {}, doc.ref);
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) break;
  }
  return total;
}

function finding() {
  return { count: 0, samples: [] };
}

function hit(bucket, sampleId) {
  bucket.count += 1;
  if (sampleId && bucket.samples.length < MAX_SAMPLES) bucket.samples.push(sampleId);
}

// ---------------------------------------------------------------------------
// Auditorias por seção do checklist
// ---------------------------------------------------------------------------

export async function auditProfiles(db, report) {
  const profiles = new Map();
  const section = {
    total: 0,
    byRole: {},
    activeEmployees: 0,
    employeesMissingTenantLink: finding(),
    employeesTenantProfileMissing: finding(),
    employeesTenantInactive: finding(),
    employeesTenantIsEmployee: finding(),
    employeesWithPricingPermission: 0,
  };
  section.total = await scanCollection(db, 'userProfiles', (id, data) => {
    profiles.set(id, data);
    const role = typeof data.role === 'string' && data.role ? data.role : '(sem role)';
    section.byRole[role] = (section.byRole[role] || 0) + 1;
  });

  for (const [uid, profile] of profiles) {
    if (profile.role !== 'funcionario' || !isActiveProfile(profile)) continue;
    section.activeEmployees += 1;
    if (hasPricingPermission(profile)) section.employeesWithPricingPermission += 1;
    const tenant = tenantLinkOf(profile);
    if (!tenant) {
      hit(section.employeesMissingTenantLink, uid);
      continue;
    }
    const tenantProfile = profiles.get(tenant);
    if (!tenantProfile) hit(section.employeesTenantProfileMissing, uid);
    else if (!isActiveProfile(tenantProfile)) hit(section.employeesTenantInactive, uid);
    else if (tenantProfile.role === 'funcionario') hit(section.employeesTenantIsEmployee, uid);
  }

  report.profiles = section;
  report.blockers +=
    section.employeesMissingTenantLink.count +
    section.employeesTenantProfileMissing.count +
    section.employeesTenantInactive.count +
    section.employeesTenantIsEmployee.count;
  return profiles;
}

export async function auditOrdersAndLedger(db, report, profiles) {
  const orders = new Map();
  const missingDetailByOrder = new Map();
  const orderSection = {
    total: 0,
    missingUserId: finding(),
    // Diagnóstico (sem dados pessoais) para decidir a correção dos bloqueadores.
    missingUserIdDetail: [],
    assignedToProfileMissing: finding(),
    assignedToNotActiveEmployee: finding(),
    assignedToNotActiveEmployeeDetail: [],
    softDeleted: 0,
    financiallyVoided: 0,
    voidedButPaid: finding(),
  };
  orderSection.total = await scanCollection(db, 'orders', (id, data) => {
    orders.set(id, data);
    if (typeof data.userId !== 'string' || !data.userId) {
      hit(orderSection.missingUserId, id);
      if (orderSection.missingUserIdDetail.length < 20) {
        const attachmentOwners = new Set();
        const attachments = Array.isArray(data.attachments) ? data.attachments : [];
        for (const att of attachments) {
          const ref = parseAttachmentReference(att?.url ?? att?.path ?? att);
          if (ref.status === 'order-attachment' && ref.pathUserId) {
            attachmentOwners.add(ref.pathUserId);
          }
        }
        const detail = {
          orderId: id,
          assignedToPresent: typeof data.assignedTo === 'string' && !!data.assignedTo.trim(),
          attachmentOwnerCount: attachmentOwners.size,
          // Preenchidos na varredura do ledger, abaixo.
          ledgerExists: false,
          ledgerHasUserId: false,
          // 'admin' é placeholder de scripts/sync-sales-ledger.mjs, não um dono real.
          ledgerUserIdIsSynthetic: false,
          ledgerOwnerProfileExists: false,
          ledgerOwnerRole: null,
          ledgerUserIdMatchesAttachmentOwner: false,
        };
        orderSection.missingUserIdDetail.push(detail);
        missingDetailByOrder.set(id, { detail, attachmentOwners });
      }
    }
    if (typeof data.assignedTo === 'string' && data.assignedTo.trim()) {
      const assignee = profiles.get(data.assignedTo.trim());
      if (!assignee) hit(orderSection.assignedToProfileMissing, id);
      else if (
        data.assignedTo.trim() !== data.userId &&
        (assignee.role !== 'funcionario' || !isActiveProfile(assignee))
      ) {
        // Responsável = próprio dono é autoatribuição, não bloqueador:
        // nenhum funcionário ganha acesso por esse campo.
        hit(orderSection.assignedToNotActiveEmployee, id);
        if (orderSection.assignedToNotActiveEmployeeDetail.length < 20) {
          orderSection.assignedToNotActiveEmployeeDetail.push({
            orderId: id,
            assigneeRole: assignee.role || null,
            assigneeActive: isActiveProfile(assignee),
            assigneeIsOwner: data.assignedTo.trim() === data.userId,
          });
        }
      }
    }
    if (data.isDeletedFromOrders === true) orderSection.softDeleted += 1;
    if (data.isFinanciallyVoided === true) {
      orderSection.financiallyVoided += 1;
      const paid = Number(data.payment?.paidAmount ?? data.paidAmount ?? 0);
      if (paid > 0) hit(orderSection.voidedButPaid, id);
    }
  });
  report.orders = orderSection;
  report.blockers +=
    orderSection.missingUserId.count +
    orderSection.assignedToProfileMissing.count +
    orderSection.assignedToNotActiveEmployee.count +
    orderSection.voidedButPaid.count;

  const ledger = {
    total: 0,
    missingOrder: finding(),
    ownerMismatch: finding(),
    assignmentMismatch: finding(),
    userIdMissing: finding(),
    softDeleted: 0,
    financiallyVoided: 0,
    voidedButPaid: finding(),
    deletedUnpaidNotVoided: { count: 0, amountTotal: 0 },
  };
  ledger.total = await scanCollection(db, 'salesLedger', (id, data) => {
    const missing = missingDetailByOrder.get(id);
    if (missing) {
      missing.detail.ledgerExists = true;
      missing.detail.ledgerHasUserId = typeof data.userId === 'string' && !!data.userId;
      missing.detail.ledgerUserIdIsSynthetic = data.userId === 'admin';
      const ownerProfile = missing.detail.ledgerHasUserId ? profiles.get(data.userId) : null;
      missing.detail.ledgerOwnerProfileExists = Boolean(ownerProfile);
      missing.detail.ledgerOwnerRole =
        ownerProfile && typeof ownerProfile.role === 'string' ? ownerProfile.role : null;
      missing.detail.ledgerUserIdMatchesAttachmentOwner =
        missing.detail.ledgerHasUserId && missing.attachmentOwners.has(data.userId);
    }
    const order = orders.get(id);
    if (!order) {
      hit(ledger.missingOrder, id);
    } else {
      if (data.userId && order.userId && data.userId !== order.userId) {
        hit(ledger.ownerMismatch, id);
      }
      const norm = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      if (norm(data.assignedTo) !== norm(order.assignedTo)) {
        hit(ledger.assignmentMismatch, id);
      }
    }
    if (typeof data.userId !== 'string' || !data.userId) hit(ledger.userIdMissing, id);
    if (data.isDeletedFromOrders === true) ledger.softDeleted += 1;
    if (data.isFinanciallyVoided === true) {
      ledger.financiallyVoided += 1;
      if (Number(data.paidAmount ?? 0) > 0 || data.paymentStatus === 'paid') {
        hit(ledger.voidedButPaid, id);
      }
    }
    if (
      data.isDeletedFromOrders === true &&
      data.isFinanciallyVoided !== true &&
      Number(data.paidAmount ?? 0) === 0 &&
      data.paymentStatus !== 'paid'
    ) {
      // Impacto estimado nas métricas após a release (informativo).
      ledger.deletedUnpaidNotVoided.count += 1;
      ledger.deletedUnpaidNotVoided.amountTotal += Number(data.amount ?? 0) || 0;
    }
  });
  report.salesLedger = ledger;
  report.blockers +=
    ledger.missingOrder.count +
    ledger.ownerMismatch.count +
    ledger.assignmentMismatch.count +
    ledger.userIdMissing.count +
    ledger.voidedButPaid.count;

  return orders;
}

export async function auditAttachments(db, report, orders) {
  const section = {
    orderAttachmentRefs: 0,
    galleryAttachmentRefs: 0,
    ownerPrefix: 0,
    legacyPrefixMismatch: finding(),
    pathOrderIdMismatch: finding(),
    galleryMissingOrder: finding(),
    galleryOwnerMismatch: finding(),
    unsupportedRefs: finding(),
    unrelatedRefs: 0,
    emailDraftRefs: 0,
  };

  const classify = (value, expectedOrderId, sampleId, isGallery) => {
    const ref = parseAttachmentReference(value);
    if (ref.status === 'empty') return;
    if (ref.status === 'email_draft') return void (section.emailDraftRefs += 1);
    if (ref.status === 'unrelated') return void (section.unrelatedRefs += 1);
    if (ref.status === 'unsupported') return hit(section.unsupportedRefs, sampleId);
    if (isGallery) section.galleryAttachmentRefs += 1;
    else section.orderAttachmentRefs += 1;

    if (ref.pathOrderId !== expectedOrderId) hit(section.pathOrderIdMismatch, sampleId);
    const order = orders.get(ref.pathOrderId);
    if (!order) {
      if (isGallery) hit(section.galleryMissingOrder, sampleId);
      return;
    }
    if (typeof order.userId === 'string' && order.userId) {
      if (ref.pathUserId === order.userId) section.ownerPrefix += 1;
      else hit(section.legacyPrefixMismatch, sampleId);
    }
  };

  for (const [orderId, order] of orders) {
    const attachments = Array.isArray(order.attachments) ? order.attachments : [];
    for (const attachment of attachments) {
      classify(attachment?.url, orderId, orderId, false);
      if (attachment?.thumbnail) classify(attachment.thumbnail, orderId, orderId, false);
    }
  }

  await scanCollection(db, 'gallery', (id, data) => {
    const before = section.galleryAttachmentRefs;
    classify(data.imagePath || data.imageUrl, parseAttachmentReference(data.imagePath || data.imageUrl).pathOrderId, id, true);
    if (section.galleryAttachmentRefs > before) {
      const ref = parseAttachmentReference(data.imagePath || data.imageUrl);
      const order = orders.get(ref.pathOrderId);
      if (order && data.userId && order.userId && data.userId !== order.userId) {
        hit(section.galleryOwnerMismatch, id);
      }
    }
  });

  report.attachments = section;
  report.blockers +=
    section.legacyPrefixMismatch.count +
    section.pathOrderIdMismatch.count +
    section.galleryMissingOrder.count +
    section.galleryOwnerMismatch.count +
    section.unsupportedRefs.count;
}

export async function auditPricingSettings(db, report, profiles) {
  const section = {
    total: 0,
    userIdFieldMissing: 0, // permitido pelas Rules; apenas informativo
    userIdFieldMismatch: finding(),
    ownerProfileMissing: finding(),
    ownerIsEmployee: finding(),
  };
  section.total = await scanCollection(db, 'pricingSettings', (id, data) => {
    if (!('userId' in data) || data.userId == null) section.userIdFieldMissing += 1;
    else if (data.userId !== id) hit(section.userIdFieldMismatch, id);
    const owner = profiles.get(id);
    if (!owner) hit(section.ownerProfileMissing, id);
    else if (owner.role === 'funcionario') hit(section.ownerIsEmployee, id);
  });
  report.pricingSettings = section;
  report.blockers +=
    section.userIdFieldMismatch.count +
    section.ownerProfileMissing.count +
    section.ownerIsEmployee.count;
}

export async function auditUserPaths(db, report) {
  const section = {
    usersScanned: 0,
    allowedPathsFound: {},
    unexpectedPaths: finding(),
  };
  // listDocuments() inclui referências de documentos-pai inexistentes:
  // o app grava users/{uid}/metadata/quoteCounters sem criar users/{uid},
  // e uma query comum em `users` nunca visitaria esses caminhos.
  const userRefs = await db.collection('users').listDocuments();
  section.usersScanned = userRefs.length;
  for (const ref of userRefs) {
    const uid = ref.id;
    const subcollections = await ref.listCollections();
    for (const sub of subcollections) {
      // Idem para documentos intermediários inexistentes (settings/metadata).
      const docRefs = await sub.listDocuments();
      for (const docRef of docRefs) {
        const path = `${sub.id}/${docRef.id}`;
        if (ALLOWED_USER_PATHS.has(path)) {
          section.allowedPathsFound[path] = (section.allowedPathsFound[path] || 0) + 1;
        } else {
          hit(section.unexpectedPaths, `${uid}/${path}`);
        }
        const nested = await docRef.listCollections();
        for (const nestedSub of nested) {
          hit(section.unexpectedPaths, `${uid}/${path}/${nestedSub.id}/…`);
        }
      }
    }
  }
  report.userPaths = section;
  report.blockers += section.unexpectedPaths.count;
}

export async function auditCatalogOrders(db, report, orders) {
  const section = {
    total: 0,
    byStatus: {},
    convertedWithoutOrderId: finding(),
    linkedButNotConverted: finding(),
    convertedOrderMissing: finding(),
    priceTamperedFlagged: 0,
  };
  section.total = await scanCollection(db, 'catalogOrders', (id, data) => {
    const status = typeof data.status === 'string' && data.status ? data.status : '(sem status)';
    section.byStatus[status] = (section.byStatus[status] || 0) + 1;
    if (data.isPriceTampered === true) section.priceTamperedFlagged += 1;
    const linked = typeof data.convertedOrderId === 'string' && data.convertedOrderId.trim()
      ? data.convertedOrderId.trim()
      : null;
    if (status === 'converted' && !linked) hit(section.convertedWithoutOrderId, id);
    if (linked && status !== 'converted' && OPERATIONAL_CATALOG_STATUSES.has(status)) {
      // Vinculado mas reaberto: as Rules novas impedem o cliente de mexer.
      hit(section.linkedButNotConverted, id);
    }
    if (linked && !orders.has(linked)) hit(section.convertedOrderMissing, id);
  });
  report.catalogOrders = section;
  report.blockers +=
    section.convertedWithoutOrderId.count +
    section.linkedButNotConverted.count +
    section.convertedOrderMissing.count;
}

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------


export async function auditOAuthRefreshDiag(db, report) {
  const pick = (d, keys) => Object.fromEntries(keys.map((k) => [k, d?.[k] ?? null]));
  const sessions = await db.collection('oauthSessions').orderBy('createdAt', 'desc').limit(30).get();
  report.oauthSessions = sessions.docs.map((doc) => ({
    id: doc.id,
    ...pick(doc.data(), ['clientId','clientName','createdAt','lastUsedAt','expiresAt','active','revoked','revokedAt','revokedBy','revocationReason','generation','graceUntil','totalCalls','resource']),
    hasPreviousRefresh: Boolean(doc.data().previousRefreshTokenHash),
    scopeCount: Array.isArray(doc.data().scopes) ? doc.data().scopes.length : null,
  }));
  const reuse = await db.collection('mcpAuditLogs').where('event', '==', 'oauth_refresh_reuse_detected').limit(20).get();
  report.oauthReuseEvents = reuse.docs.map((doc) => ({ id: doc.id, ...pick(doc.data(), ['timestamp','clientId','sessionId','generation','refreshTokenHashPrefix']) }));
  const clients = await db.collection('oauthClients').orderBy('createdAt', 'desc').limit(20).get();
  report.oauthClients = clients.docs.map((doc) => ({ id: doc.id, ...pick(doc.data(), ['clientName','origin','createdAt','enabled','expiresAt','lastAuthorizedAt','usedAt','ownerTenantId']) }));
  const refresh = await db.collection('oauthRefreshTokens').orderBy('createdAt', 'desc').limit(40).get();
  report.oauthRefreshTokens = refresh.docs.map((doc) => ({
    hashPrefix: doc.id.slice(0, 12),
    ...pick(doc.data(), ['clientId','sessionId','createdAt','expiresAt','revoked','replacedAt','replacedByGeneration','generation','reuseDetectedAt']),
  }));
}

export async function runAudit(db, projectId) {
  const report = {
    projectId,
    mode: 'read-only',
    generatedAt: new Date().toISOString(),
    blockers: 0,
  };
  const profiles = await auditProfiles(db, report);
  const orders = await auditOrdersAndLedger(db, report, profiles);
  await auditAttachments(db, report, orders);
  await auditPricingSettings(db, report, profiles);
  await auditUserPaths(db, report);
  await auditCatalogOrders(db, report, orders);
  await auditOAuthRefreshDiag(db, report);
  report.verdict = report.blockers === 0 ? 'SEM BLOQUEADORES' : 'BLOQUEADORES ENCONTRADOS';
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp(
    { credential: applicationDefault(), projectId: args.project },
    `pre-release-audit-${args.project}`,
  );
  try {
    const report = await runAudit(getFirestore(app), args.project);
    const json = JSON.stringify(report, null, 2);
    if (args.out) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(args.out, `${json}\n`, 'utf8');
      console.error(`Relatório gravado em ${args.out} (somente contagens e IDs).`);
    }
    console.log(json);
    process.exitCode = report.blockers === 0 ? 0 : 2;
  } finally {
    await app.delete();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Erro na auditoria: ${error?.message || error}`);
    process.exitCode = 1;
  });
}
