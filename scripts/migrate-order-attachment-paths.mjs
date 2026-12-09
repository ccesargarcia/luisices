#!/usr/bin/env node
/**
 * Move order attachment objects to the order owner's Storage prefix and rewrite
 * references in orders/gallery. Dry-run is the default; source objects are kept.
 * Remote writes are intentionally restricted to Dev (luisices-dev).
 */
import admin from 'firebase-admin';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const DEV_PROJECT = 'luisices-dev';
const DEMO_PROJECT = 'demo-luisices-review';
const PAGE_SIZE = 100;

export function parseOrderAttachmentUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  let objectPath;
  if (parsed.hostname === 'firebasestorage.googleapis.com') {
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match) return null;
    try {
      objectPath = decodeURIComponent(match[2]);
    } catch {
      return null;
    }
    if (match[1] !== 'luisices-dev.firebasestorage.app' && match[1] !== 'luisices-dev.appspot.com') return null;
  } else if (parsed.hostname === 'cdn-dev.luisices.com.br') {
    try {
      objectPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    } catch {
      return null;
    }
  } else {
    return null;
  }

  if (!objectPath || objectPath.includes('\\')) return null;
  const segments = objectPath.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  const match = objectPath.match(/^users\/([^/]+)\/orders\/([^/]+)\/(.+)$/);
  if (!match || match[2] === 'email_draft') return null;

  return {
    origin: parsed.origin,
    isFirebaseUrl: parsed.hostname === 'firebasestorage.googleapis.com',
    bucket: parsed.hostname === 'firebasestorage.googleapis.com' ? parsed.pathname.split('/')[3] : null,
    objectPath,
    pathUserId: match[1],
    orderId: match[2],
    objectSuffix: match[3],
    search: parsed.search,
  };
}

export function buildMigratedOrderAttachmentUrl(value, destinationPath, token) {
  const parsed = parseOrderAttachmentUrl(value);
  if (!parsed || !destinationPath || !token) return null;
  const url = new URL(value);
  if (parsed.isFirebaseUrl) {
    url.pathname = `/v0/b/${parsed.bucket}/o/${encodeURIComponent(destinationPath)}`;
  } else {
    url.pathname = `/${destinationPath.split('/').map(encodeURIComponent).join('/')}`;
  }
  url.searchParams.set('alt', url.searchParams.get('alt') || 'media');
  url.searchParams.set('token', token);
  return url.toString();
}

export function parseGalleryOrderAttachmentReference(value) {
  if (typeof value !== 'string' || !value.trim()) return { status: 'empty' };
  let objectPath = value.trim();
  let environment = 'path';
  if (/^https?:\/\//i.test(objectPath)) {
    let url;
    try { url = new URL(objectPath); } catch { return { status: 'unsupported' }; }
    if (url.hostname === 'cdn-dev.luisices.com.br') environment = 'dev';
    else if (url.hostname === 'cdn.luisices.com.br') environment = 'other';
    else if (url.hostname === 'firebasestorage.googleapis.com') {
      const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
      if (!match) return { status: 'unsupported' };
      environment = match[1] === 'luisices-dev.firebasestorage.app' || match[1] === 'luisices-dev.appspot.com'
        ? 'dev'
        : 'other';
      try { objectPath = decodeURIComponent(match[2]); } catch { return { status: 'unsupported' }; }
    } else {
      return { status: 'unrelated' };
    }
    if (url.hostname === 'cdn-dev.luisices.com.br' || url.hostname === 'cdn.luisices.com.br') {
      try { objectPath = decodeURIComponent(url.pathname.replace(/^\/+/, '')); } catch { return { status: 'unsupported' }; }
    }
  }
  objectPath = objectPath.split('?')[0];
  if (objectPath.includes('\\') || objectPath.split('/').some((segment) => segment === '.' || segment === '..')) {
    return { status: 'unsupported' };
  }
  const match = objectPath.match(/^users\/([^/]+)\/orders\/([^/]+)\/(.+)$/);
  if (!match) return { status: 'unrelated' };
  if (match[2] === 'email_draft' || environment === 'other') return { status: 'unsupported' };
  return {
    status: 'order-attachment',
    environment,
    objectPath,
    pathUserId: match[1],
    pathOrderId: match[2],
  };
}

export async function auditGalleryOrderAttachmentLinks({ db, logger = console }) {
  if (!db) throw new TypeError('db é obrigatório.');
  const stats = {
    galleryItemsScanned: 0,
    attachmentReferences: 0,
    alreadyOwnerPrefix: 0,
    legacyPrefixMismatch: 0,
    missingOrders: 0,
    mismatchedOrderIds: 0,
    missingOrderOwner: 0,
    unsupportedReferences: 0,
    unrelatedGalleryMedia: 0,
  };
  const ownerByOrderId = new Map();
  let cursor = null;
  while (true) {
    let query = db.collection('gallery').orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    cursor = page.docs[page.docs.length - 1];
    for (const galleryDoc of page.docs) {
      stats.galleryItemsScanned += 1;
      const data = galleryDoc.data() || {};
      const reference = parseGalleryOrderAttachmentReference(data.imagePath || data.imageUrl);
      if (reference.status === 'unrelated' || reference.status === 'empty') {
        stats.unrelatedGalleryMedia += 1;
        continue;
      }
      if (reference.status === 'unsupported') {
        stats.unsupportedReferences += 1;
        continue;
      }
      stats.attachmentReferences += 1;
      const linkedOrderId = typeof data.orderId === 'string' && data.orderId ? data.orderId : reference.pathOrderId;
      if (linkedOrderId !== reference.pathOrderId) {
        stats.mismatchedOrderIds += 1;
        continue;
      }
      let orderInfo = ownerByOrderId.get(reference.pathOrderId);
      if (orderInfo === undefined) {
        const order = await db.collection('orders').doc(reference.pathOrderId).get();
        const ownerUid = order.exists && typeof order.data()?.userId === 'string' ? order.data().userId : null;
        orderInfo = { exists: order.exists, ownerUid };
        ownerByOrderId.set(reference.pathOrderId, orderInfo);
      }
      if (!orderInfo.exists) {
        stats.missingOrders += 1;
      } else if (!orderInfo.ownerUid) {
        stats.missingOrderOwner += 1;
      } else if (reference.pathUserId === orderInfo.ownerUid) {
        stats.alreadyOwnerPrefix += 1;
      } else {
        stats.legacyPrefixMismatch += 1;
      }
    }
    if (page.size < PAGE_SIZE) break;
  }

  logger.log(`Itens da galeria analisados: ${stats.galleryItemsScanned}`);
  logger.log(`Referências a anexos de pedido: ${stats.attachmentReferences}`);
  logger.log(`Já no prefixo do proprietário: ${stats.alreadyOwnerPrefix}`);
  logger.log(`Prefixo divergente do proprietário: ${stats.legacyPrefixMismatch}`);
  logger.log(`Pedido inexistente/divergente/sem proprietário: ${stats.missingOrders}/${stats.mismatchedOrderIds}/${stats.missingOrderOwner}`);
  logger.log(`Referências fora do escopo/incompatíveis: ${stats.unrelatedGalleryMedia}/${stats.unsupportedReferences}`);
  logger.log('Auditoria da galeria concluída; nenhuma gravação foi feita. URLs e tokens não são exibidos.');
  return stats;
}

export function planOrderAttachmentPathMigration(orderId, orderData) {
  const ownerUid = typeof orderData?.userId === 'string' ? orderData.userId.trim() : '';
  const diagnostics = {
    referencesScanned: 0,
    recognizedReferences: 0,
    alreadyOwnerPrefix: 0,
    unsupportedReferences: 0,
    mismatchedOrderReferences: 0,
  };
  if (!ownerUid || !Array.isArray(orderData?.attachments)) {
    return { ownerUid, objects: [], diagnostics };
  }

  const objects = new Map();
  for (const attachment of orderData.attachments) {
    if (!attachment || typeof attachment !== 'object') continue;
    for (const field of ['url', 'thumbnail']) {
      const value = attachment[field];
      if (typeof value !== 'string' || !value.trim()) continue;
      diagnostics.referencesScanned += 1;
      const parsed = parseOrderAttachmentUrl(value);
      if (!parsed) {
        diagnostics.unsupportedReferences += 1;
        continue;
      }
      diagnostics.recognizedReferences += 1;
      if (parsed.orderId !== orderId) {
        diagnostics.mismatchedOrderReferences += 1;
        continue;
      }
      if (parsed.pathUserId === ownerUid) {
        diagnostics.alreadyOwnerPrefix += 1;
        continue;
      }
      const destinationPath = `users/${ownerUid}/orders/${orderId}/${parsed.objectSuffix}`;
      const current = objects.get(parsed.objectPath) || { sourcePath: parsed.objectPath, destinationPath, links: [] };
      current.links.push({ field, sourceUrl: value });
      objects.set(parsed.objectPath, current);
    }
  }
  return { ownerUid, objects: [...objects.values()], diagnostics };
}

function firstToken(metadata) {
  const raw = metadata?.metadata?.firebaseStorageDownloadTokens;
  return typeof raw === 'string' ? raw.split(',').map((value) => value.trim()).find(Boolean) || null : null;
}

async function ensureDestinationCopy(bucket, sourcePath, destinationPath, ownerUid, orderId) {
  const source = bucket.file(sourcePath);
  const destination = bucket.file(destinationPath);
  const [[sourceExists], [destinationExists]] = await Promise.all([source.exists(), destination.exists()]);
  if (!sourceExists) return { status: 'missing-source' };

  const [sourceMetadata] = await source.getMetadata();
  let destinationMetadata = null;
  if (destinationExists) {
    [destinationMetadata] = await destination.getMetadata();
    const isPriorMigration = destinationMetadata?.metadata?.migratedFromOrderAttachmentPath === sourcePath;
    const sameObject = sourceMetadata.size === destinationMetadata.size
      && sourceMetadata.md5Hash
      && sourceMetadata.md5Hash === destinationMetadata.md5Hash;
    if (!isPriorMigration && !sameObject) return { status: 'destination-conflict' };
  } else {
    await source.copy(destination);
    [destinationMetadata] = await destination.getMetadata();
  }

  const token = firstToken(destinationMetadata) || randomUUID();
  await destination.setMetadata({
    metadata: {
      ...(destinationMetadata?.metadata || {}),
      firebaseStorageDownloadTokens: token,
      migratedFromOrderAttachmentPath: sourcePath,
      migratedOrderId: orderId,
      migratedOwnerUid: ownerUid,
    },
  });
  return { status: destinationExists ? 'already-copied' : 'copied', token };
}

async function inspectMigrationObject(bucket, sourcePath, destinationPath) {
  const source = bucket.file(sourcePath);
  const destination = bucket.file(destinationPath);
  const [[sourceExists], [destinationExists]] = await Promise.all([source.exists(), destination.exists()]);
  if (!sourceExists) return 'missing-source';
  if (!destinationExists) return 'ready-to-copy';

  const [[sourceMetadata], [destinationMetadata]] = await Promise.all([
    source.getMetadata(),
    destination.getMetadata(),
  ]);
  const isPriorMigration = destinationMetadata?.metadata?.migratedFromOrderAttachmentPath === sourcePath;
  const sameObject = sourceMetadata.size === destinationMetadata.size
    && sourceMetadata.md5Hash
    && sourceMetadata.md5Hash === destinationMetadata.md5Hash;
  return isPriorMigration || sameObject ? 'already-copied' : 'destination-conflict';
}

async function rewriteOrderReferences(db, orderId, ownerUid, replacements) {
  const orderRef = db.collection('orders').doc(orderId);
  const orderResult = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) return 'missing-order';
    const current = snapshot.data() || {};
    if (current.userId !== ownerUid || !Array.isArray(current.attachments)) return 'changed-order';

    let updatedLinks = 0;
    const attachments = current.attachments.map((attachment) => {
      if (!attachment || typeof attachment !== 'object') return attachment;
      const next = { ...attachment };
      for (const field of ['url', 'thumbnail']) {
        const parsed = parseOrderAttachmentUrl(next[field]);
        const replacement = parsed && replacements.get(parsed.objectPath);
        if (replacement) {
          next[field] = buildMigratedOrderAttachmentUrl(next[field], replacement.destinationPath, replacement.token);
          if (next[field] !== attachment[field]) updatedLinks += 1;
        }
      }
      return next;
    });
    if (updatedLinks > 0) transaction.update(orderRef, { attachments });
    return updatedLinks;
  });

  const gallery = await db.collection('gallery').where('orderId', '==', orderId).get();
  let galleryUpdates = 0;
  for (const item of gallery.docs) {
    const galleryUpdated = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(item.ref);
      if (!snapshot.exists) return false;
      const current = snapshot.data() || {};
      if (current.orderId !== orderId) return false;
      const parsed = parseOrderAttachmentUrl(current.imageUrl);
      const replacement = parsed && replacements.get(parsed.objectPath);
      if (!replacement) return false;
      transaction.update(item.ref, {
        userId: ownerUid,
        imageUrl: buildMigratedOrderAttachmentUrl(current.imageUrl, replacement.destinationPath, replacement.token),
      });
      return true;
    });
    if (galleryUpdated) galleryUpdates += 1;
  }
  return { orderLinksUpdated: orderResult, galleryUpdates };
}

export async function migrateOrderAttachmentPaths({ db, bucket, dryRun = true, logger = console }) {
  if (!db || !bucket) throw new TypeError('db e bucket são obrigatórios.');
  const stats = {
    ordersScanned: 0,
    referencesScanned: 0,
    recognizedReferences: 0,
    alreadyOwnerPrefix: 0,
    unsupportedReferences: 0,
    mismatchedOrderReferences: 0,
    objectsPlanned: 0,
    objectsReadyToCopy: 0,
    objectsCopied: 0,
    objectsAlreadyCopied: 0,
    linksRewritten: 0,
    missingSources: 0,
    conflicts: 0,
    errors: 0,
  };
  let cursor = null;

  while (true) {
    let query = db.collection('orders').orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    cursor = page.docs[page.docs.length - 1];

    for (const orderDoc of page.docs) {
      stats.ordersScanned += 1;
      const plan = planOrderAttachmentPathMigration(orderDoc.id, orderDoc.data());
      for (const key of [
        'referencesScanned',
        'recognizedReferences',
        'alreadyOwnerPrefix',
        'unsupportedReferences',
        'mismatchedOrderReferences',
      ]) stats[key] += plan.diagnostics[key];
      stats.objectsPlanned += plan.objects.length;
      if (plan.objects.length === 0) continue;

      if (dryRun) {
        for (const object of plan.objects) {
          try {
            const status = await inspectMigrationObject(bucket, object.sourcePath, object.destinationPath);
            if (status === 'missing-source') stats.missingSources += 1;
            else if (status === 'destination-conflict') stats.conflicts += 1;
            else if (status === 'already-copied') stats.objectsAlreadyCopied += 1;
            else stats.objectsReadyToCopy += 1;
          } catch (error) {
            stats.errors += 1;
            logger.error(`[migrate-order-attachment-paths] Falha ao inspecionar objeto (caminhos omitidos): ${error?.message || 'erro desconhecido'}`);
          }
        }
        continue;
      }

      const replacements = new Map();
      for (const object of plan.objects) {
        try {
          const result = await ensureDestinationCopy(
            bucket,
            object.sourcePath,
            object.destinationPath,
            plan.ownerUid,
            orderDoc.id,
          );
          if (result.status === 'missing-source') {
            stats.missingSources += 1;
          } else if (result.status === 'destination-conflict') {
            stats.conflicts += 1;
          } else {
            if (result.status === 'copied') stats.objectsCopied += 1;
            else stats.objectsAlreadyCopied += 1;
            replacements.set(object.sourcePath, { destinationPath: object.destinationPath, token: result.token });
          }
        } catch (error) {
          stats.errors += 1;
          logger.error(`[migrate-order-attachment-paths] Falha ao copiar objeto (caminhos omitidos): ${error?.message || 'erro desconhecido'}`);
        }
      }

      if (replacements.size > 0) {
        const result = await rewriteOrderReferences(db, orderDoc.id, plan.ownerUid, replacements);
        stats.linksRewritten += result.orderLinksUpdated;
        stats.linksRewritten += result.galleryUpdates;
      }
    }
    if (page.size < PAGE_SIZE) break;
  }

  logger.log(`Pedidos analisados: ${stats.ordersScanned}`);
  logger.log(`Referências de anexos analisadas: ${stats.referencesScanned}`);
  logger.log(`Referências reconhecidas: ${stats.recognizedReferences}`);
  logger.log(`Já no prefixo do proprietário: ${stats.alreadyOwnerPrefix}`);
  logger.log(`URL/formato fora do escopo: ${stats.unsupportedReferences}`);
  logger.log(`Pedido da URL divergente: ${stats.mismatchedOrderReferences}`);
  logger.log(`Objetos planejados: ${stats.objectsPlanned}`);
  if (dryRun) logger.log(`Objetos prontos para copiar: ${stats.objectsReadyToCopy}`);
  logger.log(`Objetos copiados: ${stats.objectsCopied}`);
  logger.log(`Objetos já copiados: ${stats.objectsAlreadyCopied}`);
  logger.log(`Referências atualizadas: ${stats.linksRewritten}`);
  logger.log(`Origem ausente/conflito/erro: ${stats.missingSources}/${stats.conflicts}/${stats.errors}`);
  logger.log('Objetos de origem foram preservados; a migração não revoga links antigos.');
  if (dryRun) logger.log('Simulação concluída; nenhuma gravação foi feita.');
  return stats;
}

function readArg(name) {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length) || null;
}

async function main() {
  const projectId = readArg('project');
  const apply = process.argv.includes('--apply');
  const auditGallery = process.argv.includes('--audit-gallery');
  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST);
  const confirmedProject = readArg('confirm-project');

  if (![DEV_PROJECT, DEMO_PROJECT].includes(projectId)) {
    throw new Error(`Informe --project=${DEV_PROJECT} ou --project=${DEMO_PROJECT}; produção não é permitida neste script.`);
  }
  if (emulator && projectId !== DEMO_PROJECT) throw new Error(`No Emulator, use --project=${DEMO_PROJECT}.`);
  if (!emulator && projectId === DEMO_PROJECT) throw new Error(`${DEMO_PROJECT} exige Firestore e Storage Emulator ativos.`);
  if (apply && !emulator && confirmedProject !== projectId) {
    throw new Error('Gravação em Dev exige --confirm-project=luisices-dev.');
  }

  const app = admin.apps[0] || admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId,
    storageBucket: projectId === DEV_PROJECT ? 'luisices-dev.firebasestorage.app' : `${DEMO_PROJECT}.appspot.com`,
  });
  try {
    console.log(`Projeto: ${projectId}`);
    console.log(`Destino: ${emulator ? 'Firestore/Storage Emulator' : 'Dev remoto'}`);
    if (auditGallery && apply) throw new Error('--audit-gallery é somente leitura e não aceita --apply.');
    if (auditGallery) {
      await auditGalleryOrderAttachmentLinks({ db: admin.firestore(app) });
      return;
    }
    console.log(`Modo: ${apply ? 'APLICAR (copiar e atualizar referências; preservar origem)' : 'SIMULAÇÃO (somente leitura)'}`);
    const stats = await migrateOrderAttachmentPaths({
      db: admin.firestore(app),
      bucket: admin.storage(app).bucket(),
      dryRun: !apply,
    });
    if (stats.errors || stats.conflicts || stats.missingSources) process.exitCode = 1;
  } finally {
    await app.delete();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[migrate-order-attachment-paths] ${error.message}`);
    process.exitCode = 1;
  });
}
