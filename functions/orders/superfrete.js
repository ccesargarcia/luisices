/**
 * Módulo de Integração com a API SuperFrete (Cloud Functions v2).
 * Foco exclusivo em uso interno do ateliê (Orçamentos e Pedidos).
 */

const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { HttpsError, assertActiveSession } = require('../common/runtimeCompat');
const crypto = require('crypto');
let onCall;
try {
  ({ onCall } = require('../common/sentryFunctions'));
} catch {
  onCall = (_opts, handler) => handler;
}
let SUPERFRETE_SANDBOX_TOKEN;
try {
  ({ SUPERFRETE_SANDBOX_TOKEN } = require('../common/secrets'));
} catch {
  SUPERFRETE_SANDBOX_TOKEN = { value: () => process.env.SUPERFRETE_SANDBOX_TOKEN || '' };
}

const SANDBOX_BASE_URL = 'https://sandbox.superfrete.com';
const USER_AGENT = 'Luisices/1.0.4 (contato@luisices.com.br)';

/**
 * Sanitiza CEP para 8 dígitos numéricos.
 */
function sanitizePostalCode(cep) {
  const digits = String(cep || '').replace(/\D/g, '');
  if (digits.length !== 8) {
    throw new HttpsError('invalid-argument', `CEP inválido: "${cep}". O CEP deve conter 8 dígitos numéricos.`);
  }
  return digits;
}

/**
 * Sanitiza documento (CPF ou CNPJ).
 */
function sanitizeDocument(doc) {
  return String(doc || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isValidCpfCnpj(doc) {
  const normalized = sanitizeDocument(doc);
  if (/[A-Z]/.test(normalized)) return isValidCnpj(normalized);
  const digits = normalized;
  if (digits.length === 11) {
    if (/^(\d)\1{10}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
    let c1 = (sum * 10) % 11;
    if (c1 === 10) c1 = 0;
    if (c1 !== Number(digits[9])) return false;
    sum = 0;
    for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (11 - i);
    let c2 = (sum * 10) % 11;
    if (c2 === 10) c2 = 0;
    return c2 === Number(digits[10]);
  }
  if (digits.length === 14) return isValidCnpj(digits);
  return false;
}

function isValidCnpj(value) {
  const normalized = sanitizeDocument(value);
  if (!/^[A-Z0-9]{12}\d{2}$/.test(normalized) || /^(.)\1{13}$/.test(normalized)) return false;
  const calc = (base, weights) => {
    const rem = base.split('').reduce((acc, ch, i) => acc + (ch.charCodeAt(0) - 48) * weights[i], 0) % 11;
    return rem < 2 ? 0 : 11 - rem;
  };
  const d1 = calc(normalized.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (d1 !== Number(normalized[12])) return false;
  const d2 = calc(normalized.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d2 === Number(normalized[13]);
}

function sanitizeSuperfreteMessage(value) {
  return String(value || 'Erro na integração SuperFrete.')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

function formatSuperfreteApiError(json, fallbackMessage) {
  if (!json || typeof json !== 'object') return sanitizeSuperfreteMessage(fallbackMessage);
  const base = json.message || json.error || fallbackMessage;
  const rawErrors = json.errors;
  if (!rawErrors) return sanitizeSuperfreteMessage(base);

  const details = [];
  if (Array.isArray(rawErrors)) {
    for (const item of rawErrors) {
      if (typeof item === 'string' && item.trim()) details.push(item.trim());
      else if (item && typeof item === 'object') {
        details.push(item.message || JSON.stringify(item));
      }
    }
  } else if (typeof rawErrors === 'object') {
    for (const [field, msgs] of Object.entries(rawErrors)) {
      if (Array.isArray(msgs) && msgs.length > 0) {
        details.push(`${field}: ${msgs.join(', ')}`);
      } else if (typeof msgs === 'string' && msgs.trim()) {
        details.push(`${field}: ${msgs.trim()}`);
      }
    }
  }
  const message = details.length > 0 ? `${base} (${details.join(' | ')})` : base;
  return sanitizeSuperfreteMessage(message);
}

function isSuperfretePaymentPending(json) {
  if (!json || typeof json !== 'object') return false;

  const messages = [json.message, json.error]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/sem saldo|saldo insuficiente|aguardando confirmacao do pagamento|aguardando pagamento|pagamento pendente/.test(messages)) {
    return true;
  }

  const purchase = json.purchase && typeof json.purchase === 'object' ? json.purchase : {};
  const orders = Array.isArray(purchase.orders)
    ? purchase.orders
    : Array.isArray(json.orders) ? json.orders : [];
  const statuses = [
    json.status,
    json.payment_status,
    json.paymentStatus,
    purchase.status,
    purchase.payment_status,
    purchase.paymentStatus,
    ...orders.flatMap((order) => [order?.status, order?.payment_status, order?.paymentStatus]),
  ]
    .filter((value) => typeof value === 'string')
    .map((value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s-]+/g, '_'));

  return statuses.some((status) => [
    'pending', 'pending_payment', 'waiting_payment', 'awaiting_payment',
    'aguardando_pagamento', 'payment_pending', 'unpaid', 'payment_required',
  ].includes(status));
}

function isSuperfretePaymentConfirmed(json) {
  if (!json || typeof json !== 'object') return false;
  const purchase = json.purchase && typeof json.purchase === 'object' ? json.purchase : {};
  const orders = Array.isArray(purchase.orders)
    ? purchase.orders
    : Array.isArray(json.orders) ? json.orders : [];
  const statuses = [
    json.status,
    json.payment_status,
    json.paymentStatus,
    purchase.status,
    purchase.payment_status,
    purchase.paymentStatus,
    ...orders.flatMap((order) => [order?.status, order?.payment_status, order?.paymentStatus]),
  ]
    .filter((value) => typeof value === 'string')
    .map((value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s-]+/g, '_'));

  return statuses.some((status) => [
    'processing', 'processando', 'complete', 'completo', 'completed', 'paid', 'pago', 'released', 'posted',
  ].includes(status));
}

function getSuperfreteHttpsErrorCode(status) {
  if (status === 402 || status === 401 || status === 403) return 'failed-precondition';
  if (status === 408 || status === 504) return 'deadline-exceeded';
  if (status === 409) return 'aborted';
  if (status === 429) return 'resource-exhausted';
  if (status === 400 || status === 422) return 'invalid-argument';
  if (status >= 500) return 'unavailable';
  return 'failed-precondition';
}

function createSuperfreteHttpError(status, message) {
  return new HttpsError(getSuperfreteHttpsErrorCode(status), message, {
    provider: 'superfrete',
    providerStatus: status,
  });
}

function assertDevelopmentProject() {
  if (process.env.FUNCTIONS_EMULATOR === 'true') return;
  if (process.env.GCLOUD_PROJECT !== 'luisices-dev') {
    throw new HttpsError('failed-precondition', 'A integração SuperFrete Sandbox está habilitada somente no projeto Firebase de desenvolvimento.');
  }
}

async function resolveSuperfreteSettings(db, session) {
  if (session.profile.role === 'admin') {
    const ownSnap = await db.doc(`users/${session.uid}/settings/profile`).get();
    if (ownSnap.exists && ownSnap.data()?.superfreteEnabled === true) {
      return ownSnap.data();
    }
  }

  const adminsSnap = await db
    .collection('userProfiles')
    .where('role', '==', 'admin')
    .where('active', '==', true)
    .limit(10)
    .get();

  if (!adminsSnap.empty) {
    const settingsSnaps = await Promise.all(
      adminsSnap.docs.map((adminDoc) => db.doc(`users/${adminDoc.id}/settings/profile`).get())
    );
    const enabledSnap = settingsSnaps.find(
      (snap) => snap.exists && snap.data()?.superfreteEnabled === true
    );
    if (enabledSnap) {
      return enabledSnap.data();
    }
  }

  throw new HttpsError('failed-precondition', 'A integração SuperFrete está desativada nas configurações do administrador.');
}

async function authorizeSuperfrete(request) {
  assertDevelopmentProject();
  const session = await assertActiveSession(request);
  const isAdmin = session.profile.role === 'admin';
  const hasSuperfretePermission = session.profile.permissions?.superfrete === true;
  if (!isAdmin && !hasSuperfretePermission) {
    throw new HttpsError('permission-denied', 'Você não tem permissão para acessar a integração SuperFrete.');
  }

  const superfreteSettings = await resolveSuperfreteSettings(getFirestore(), session);
  return { ...session, superfreteSettings };
}

// Keep the exports in sync with the selective Functions target in deploy-dev.yml.
function nextOrderVersion(order) {
  const currentVersion = Number.isSafeInteger(order.version) && order.version > 0
    ? order.version
    : 1;
  return currentVersion + 1;
}

async function reserveOrderForLabel(orderId, session) {
  if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
    throw new HttpsError('invalid-argument', 'Um identificador de pedido válido é obrigatório para emitir a etiqueta.');
  }

  const { uid, profile } = session;
  const db = getFirestore();
  const orderRef = db.collection('orders').doc(orderId);
  const attemptId = crypto.randomUUID();
  const result = await db.runTransaction(async (transaction) => {
    const orderSnap = await transaction.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Pedido não encontrado.');

    const order = orderSnap.data();
    const isAdmin = profile.role === 'admin';
    const isOwner = order.userId === uid;
    const isAssignedEmployee = profile.role === 'funcionario' && order.assignedTo === uid;
    if (!isAdmin && !isOwner && !isAssignedEmployee) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para emitir etiqueta para este pedido.');
    }

    if (
      order.shippingTagId ||
      order.shippingTrackingNumber ||
      order.shippingLabelUrl ||
      ['pending_payment', 'payment_unconfirmed'].includes(order.shippingStatus) ||
      ['released', 'posted', 'delivered'].includes(order.shippingStatus)
    ) {
      return {
        existing: {
          success: true,
          tagId: order.shippingTagId || '',
          status: order.shippingStatus || 'released',
          trackingCode: order.shippingTrackingNumber || null,
          labelPdfUrl: order.shippingLabelUrl || null,
          price: order.shippingCost || undefined,
        },
      };
    }

    if (order.shippingStatus === 'processing') {
      throw new HttpsError('already-exists', 'Já existe uma emissão em andamento para este pedido. Verifique o painel da SuperFrete antes de tentar novamente.');
    }

    transaction.update(orderRef, {
      shippingStatus: 'processing',
      shippingAttemptId: attemptId,
      shippingUpdatedAt: Timestamp.now(),
      shippingGeneratedBy: uid,
      shippingError: null,
      version: nextOrderVersion(order),
      updatedAt: new Date().toISOString(),
    });
    return { attemptId };
  });

  return { orderRef, ...result };
}

async function markLabelAttemptFailed(orderRef, attemptId, reason) {
  await getFirestore().runTransaction(async (transaction) => {
    const snap = await transaction.get(orderRef);
    if (!snap.exists || snap.data().shippingAttemptId !== attemptId) return;
    const order = snap.data();
    transaction.update(orderRef, {
      shippingStatus: 'failed',
      shippingError: String(reason || 'Falha antes da confirmação do pagamento.').slice(0, 300),
      shippingAttemptId: null,
      shippingUpdatedAt: Timestamp.now(),
      version: nextOrderVersion(order),
      updatedAt: new Date().toISOString(),
    });
  });
}

async function markLabelPaymentPending(orderRef, attemptId, { tagId, service, price, uid, message, status = 'pending_payment' }) {
  await getFirestore().runTransaction(async (transaction) => {
    const snap = await transaction.get(orderRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Pedido não encontrado.');
    const order = snap.data();
    if (order.shippingAttemptId !== attemptId || order.shippingStatus !== 'processing') {
      throw new HttpsError('failed-precondition', 'A tentativa de emissão mudou; consulte o pedido antes de tentar novamente.');
    }
    transaction.update(orderRef, {
      shippingTagId: tagId,
      shippingStatus: status,
      shippingTrackingNumber: null,
      shippingLabelUrl: null,
      shippingServiceId: service,
      shippingCost: Number(price) || null,
      shippingUpdatedAt: Timestamp.now(),
      shippingGeneratedBy: uid,
      shippingAttemptId: null,
      shippingError: sanitizeSuperfreteMessage(message || 'A etiqueta aguarda confirmação do pagamento na SuperFrete.'),
      version: nextOrderVersion(order),
      updatedAt: new Date().toISOString(),
    });
  });
}

/**
 * Retorna o token da API SuperFrete.
 */
function getApiToken() {
  let token = '';
  try {
    token = typeof SUPERFRETE_SANDBOX_TOKEN?.value === 'function' ? SUPERFRETE_SANDBOX_TOKEN.value() : '';
  } catch {
    token = '';
  }
  if (!token && process.env.SUPERFRETE_SANDBOX_TOKEN) {
    token = process.env.SUPERFRETE_SANDBOX_TOKEN;
  }
  if (!token) {
    throw new HttpsError(
      'failed-precondition',
      'Token da SuperFrete Sandbox não configurado nas Secrets do Firebase.'
    );
  }
  return token;
}

/**
 * Callable: Cotação de Frete (SuperFrete).
 * Endpoint interno para consulta de valores e prazos em orçamentos e pedidos.
 */
function normalizePostalDigits(value) {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

function resolveSenderPostalCode(suppliedPostalCode, settingsBusinessZipCode) {
  const suppliedDigits = normalizePostalDigits(suppliedPostalCode);
  const settingsDigits = normalizePostalDigits(settingsBusinessZipCode);
  const selected = (suppliedDigits && suppliedDigits !== '01153000')
    ? suppliedPostalCode
    : (settingsDigits ? settingsBusinessZipCode : (suppliedDigits ? suppliedPostalCode : '01153000'));
  return sanitizePostalCode(selected);
}

async function handleCalculateSuperfreteShipping(request) {
    // 1. RBAC: Garante sessão ativa e permissão granular SuperFrete (ou admin)
    const { superfreteSettings } = await authorizeSuperfrete(request);

    const data = request.data || {};
    const { fromPostalCode, toPostalCode, packageDimensions, products, services, options } = data;

    if (!toPostalCode) {
      throw new HttpsError('invalid-argument', 'O CEP de destino é obrigatório para cotação de frete.');
    }

    const cleanTo = sanitizePostalCode(toPostalCode);
    const cleanFrom = resolveSenderPostalCode(fromPostalCode, superfreteSettings?.businessZipCode);

    // Dimensões padrão caso não venha informado nem pacote nem lista de produtos
    const defaultPackage = {
      weight: 0.3,
      height: 6,
      width: 16,
      length: 20,
    };

    const packagePayload = packageDimensions
      ? {
          weight: Number(packageDimensions.weight) || defaultPackage.weight,
          height: Number(packageDimensions.height) || defaultPackage.height,
          width: Number(packageDimensions.width) || defaultPackage.width,
          length: Number(packageDimensions.length) || defaultPackage.length,
        }
      : defaultPackage;

    const requestBody = {
      from: { postal_code: cleanFrom },
      to: { postal_code: cleanTo },
      services: services || '1,2,17,3,31,33', // PAC, SEDEX, Mini Envios, Jadlog, Loggi, J&T
      options: {
        own_hand: Boolean(options?.own_hand),
        receipt: Boolean(options?.receipt),
        insurance_value: Number(options?.insurance_value) || 0,
        use_insurance_value: Boolean(options?.insurance_value && options.insurance_value > 0),
      },
    };

    if (Array.isArray(products) && products.length > 0) {
      requestBody.products = products.map((p) => ({
        quantity: Math.max(1, Number(p.quantity) || 1),
        weight: Number(p.weight) || 0.1,
        height: Number(p.height) || 2,
        width: Number(p.width) || 10,
        length: Number(p.length) || 15,
      }));
    } else {
      requestBody.package = packagePayload;
    }

    const token = getApiToken();
    const baseUrl = SANDBOX_BASE_URL;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(`${baseUrl}/api/v0/calculator`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (_jsonErr) {
        throw new HttpsError('internal', `SuperFrete retornou resposta não JSON (${response.status}): ${responseText.slice(0, 150)}`);
      }

      if (!response.ok) {
        const errorMsg = formatSuperfreteApiError(
          result,
          `Erro HTTP ${response.status} ao cotar frete na SuperFrete.`,
        );
        throw createSuperfreteHttpError(response.status, errorMsg);
      }

      // Normalização amigável das transportadoras para o frontend
      const servicesList = Array.isArray(result) ? result : [];
      const parsedServices = servicesList.map((svc) => ({
        id: svc.id,
        name: svc.name,
        company: svc.company?.name || svc.name,
        price: Number(svc.price) || 0,
        originalPrice: Number(svc.discount ? Number(svc.price) + Number(svc.discount) : svc.price) || 0,
        discount: Number(svc.discount) || 0,
        deliveryTime: Number(svc.delivery_time) || 0,
        error: svc.has_error ? svc.error : null,
      }));

      return {
        success: true,
        services: parsedServices,
        idealPackage: result?.package || packagePayload,
      };
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new HttpsError('deadline-exceeded', 'Tempo limite excedido ao consultar a SuperFrete.');
      }
      if (err instanceof HttpsError) throw err;
      throw new HttpsError('unavailable', `Falha na comunicação com a SuperFrete: ${err.message}`);
    } finally {
      clearTimeout(timeout);
    }
}

const calculateSuperfreteShipping = onCall(
  { maxInstances: 5, secrets: [SUPERFRETE_SANDBOX_TOKEN] },
  handleCalculateSuperfreteShipping
);

/**
 * Callable: Emissão de Etiqueta (SuperFrete).
 * Executa o fluxo completo: adiciona ao carrinho -> checkout com saldo -> obtém PDF da etiqueta.
 */
async function handleCreateSuperfreteLabel(request) {
    // 1. RBAC: Garante sessão ativa e permissão granular SuperFrete (ou admin)
    const session = await authorizeSuperfrete(request);
    const { uid, profile, superfreteSettings } = session;

    const data = request.data || {};
    const { orderId, from, to, service, volume, products, nonCommercial = true } = data;

    if (!to || !to.postal_code || !to.name || !to.address) {
      throw new HttpsError('invalid-argument', 'Dados obrigatórios do destinatário incompletos (nome, endereço e CEP).');
    }

    if (!from || !from.postal_code || !from.name || !from.address) {
      throw new HttpsError('invalid-argument', 'Dados obrigatórios do remetente incompletos (nome, endereço e CEP).');
    }

    const isAdmin = profile.role === 'admin';
    const effectiveFrom = isAdmin
      ? from
      : {
          name: superfreteSettings?.businessName || from.name,
          address: superfreteSettings?.businessAddress || from.address,
          number: superfreteSettings?.businessNumber || from.number,
          complement: superfreteSettings?.businessComplement ?? from.complement,
          district: superfreteSettings?.businessDistrict || from.district || 'Centro',
          city: superfreteSettings?.businessCity || from.city,
          state_abbr: superfreteSettings?.businessState || from.state_abbr,
          postal_code: resolveSenderPostalCode(from.postal_code, superfreteSettings?.businessZipCode),
          document: superfreteSettings?.superfreteSenderDocument || from.document,
        };

    const cleanToDoc = sanitizeDocument(to.document);
    if (!cleanToDoc || (cleanToDoc.length !== 11 && cleanToDoc.length !== 14)) {
      throw new HttpsError('invalid-argument', 'O CPF ou CNPJ do destinatário é obrigatório para emissão da etiqueta (11 ou 14 posições).');
    }
    if (!isValidCpfCnpj(cleanToDoc)) {
      throw new HttpsError('invalid-argument', 'O CPF ou CNPJ do destinatário é inválido.');
    }

    const cleanFromDoc = sanitizeDocument(effectiveFrom.document);
    if (cleanFromDoc && !isValidCpfCnpj(cleanFromDoc)) {
      throw new HttpsError('invalid-argument', 'O CPF ou CNPJ do remetente nas configurações do ateliê é inválido.');
    }

    // Garante nome com pelo menos 2 palavras para o remetente (exigência da SuperFrete)
    let senderName = String(effectiveFrom.name || '').trim();
    if (!senderName.includes(' ')) {
      senderName = `Ateliê ${senderName}`;
    }

    // Payload de criação no carrinho
    const cartPayload = {
      from: {
        name: senderName.slice(0, 50),
        address: String(effectiveFrom.address).slice(0, 50),
        complement: String(effectiveFrom.complement || '').slice(0, 20),
        number: String(effectiveFrom.number || ''),
        district: String(effectiveFrom.district || 'Centro').slice(0, 60),
        city: String(effectiveFrom.city).slice(0, 50),
        state_abbr: String(effectiveFrom.state_abbr || 'SP').toUpperCase().slice(0, 2),
        postal_code: sanitizePostalCode(effectiveFrom.postal_code),
        ...(cleanFromDoc ? { document: cleanFromDoc } : {}),
      },
      to: {
        name: String(to.name).trim().slice(0, 50),
        address: String(to.address).slice(0, 50),
        complement: String(to.complement || '').slice(0, 20),
        number: String(to.number || ''),
        district: String(to.district || 'Centro').slice(0, 50),
        city: String(to.city).slice(0, 50),
        state_abbr: String(to.state_abbr).toUpperCase().slice(0, 2),
        postal_code: sanitizePostalCode(to.postal_code),
        document: cleanToDoc,
        ...(typeof to.email === 'string' && to.email.trim() ? { email: to.email.trim() } : {}),
        phone: to.phone ? String(to.phone).replace(/\D/g, '').slice(0, 11) : undefined,
      },
      service: Number(service) || 1, // Padrão PAC se não especificado
      volumes: [
        {
          height: Number(volume?.height) || 6,
          width: Number(volume?.width) || 16,
          length: Number(volume?.length) || 20,
          weight: Number(volume?.weight) || 0.3,
        },
      ],
      options: {
        insurance_value: 0,
        receipt: false,
        own_hand: false,
        non_commercial: Boolean(nonCommercial),
        platform: 'Luisices',
      },
      non_comercial: nonCommercial,
    };

    // Produtos para declaração de conteúdo
    if (Array.isArray(products) && products.length > 0) {
      cartPayload.products = products.map((p) => ({
        name: String(p.name || 'Produto Personalizado').slice(0, 50),
        quantity: Math.max(1, Number(p.quantity) || 1),
        unitary_value: Math.max(1, Number(p.unitary_value || p.price) || 10),
      }));
    } else {
      cartPayload.products = [
        {
          name: 'Produto Artesanal / Personalizado',
          quantity: 1,
          unitary_value: 20,
        },
      ];
    }

    const token = getApiToken();
    const baseUrl = SANDBOX_BASE_URL;
    const headers = {
      Authorization: `Bearer ${token}`,
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    // ── Etapa 1: Adicionar frete ao carrinho SuperFrete ──────────────────────
    const reservation = await reserveOrderForLabel(orderId, session);
    if (reservation.existing) return reservation.existing;
    const { orderRef, attemptId } = reservation;

    let cartRes;
    try {
      cartRes = await fetch(`${baseUrl}/api/v0/cart`, {
        method: 'POST',
        headers,
        body: JSON.stringify(cartPayload),
      });
    } catch (err) {
      await markLabelAttemptFailed(orderRef, attemptId, err.message);
      throw new HttpsError('unavailable', `Falha antes do checkout da etiqueta: ${err.message}`);
    }

    const cartText = await cartRes.text().catch(() => '');
    let cartJson = null;
    try {
      cartJson = cartText ? JSON.parse(cartText) : null;
    } catch {
      cartJson = null;
    }
    if (!cartRes.ok || !cartJson?.id) {
      const fallbackMsg = cartText
        ? `Erro ao gerar pedido no carrinho SuperFrete (Status ${cartRes.status}): ${cartText.slice(0, 180)}`
        : `Erro ao gerar pedido no carrinho SuperFrete (Status ${cartRes.status})`;
      const errorMsg = formatSuperfreteApiError(cartJson, fallbackMsg);
      await markLabelAttemptFailed(orderRef, attemptId, errorMsg);
      throw createSuperfreteHttpError(cartRes.status, errorMsg);
    }

    const tagId = cartJson.id;

    // ── Etapa 2: Checkout (pagar a etiqueta com o saldo) ────────────────────
    let checkoutRes;
    try {
      checkoutRes = await fetch(`${baseUrl}/api/v0/checkout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orders: [tagId] }),
      });
    } catch (err) {
      // A resposta pode ter se perdido depois do débito. Mantém a reserva para
      // impedir uma segunda cobrança até a conferência manual na SuperFrete.
      throw new HttpsError('unavailable', 'Não foi possível confirmar o checkout. A emissão ficou bloqueada para evitar cobrança duplicada; confira a SuperFrete antes de liberar uma nova tentativa.');
    }

    const checkoutText = await checkoutRes.text().catch(() => '');
    let checkoutJson = null;
    try {
      checkoutJson = checkoutText ? JSON.parse(checkoutText) : null;
    } catch {
      checkoutJson = null;
    }
    const paymentPending = isSuperfretePaymentPending(checkoutJson) ||
      /sem saldo|saldo insuficiente|aguardando pagamento|pagamento pendente/i.test(checkoutText);
    if (!checkoutRes.ok || paymentPending) {
      const fallbackMsg = checkoutText
        ? `Saldo insuficiente ou falha ao debitar etiqueta da SuperFrete (Status ${checkoutRes.status}): ${checkoutText.slice(0, 180)}`
        : `Saldo insuficiente ou falha ao debitar etiqueta da SuperFrete (Status ${checkoutRes.status}).`;
      const errorMsg = formatSuperfreteApiError(checkoutJson, fallbackMsg);
      const pendingStatus = paymentPending ? 'pending_payment' : 'payment_unconfirmed';
      const pendingMessage = paymentPending
        ? errorMsg
        : `A SuperFrete não confirmou o checkout (HTTP ${checkoutRes.status}). Verifique o painel antes de qualquer nova tentativa. ${errorMsg}`;
      await markLabelPaymentPending(orderRef, attemptId, {
        tagId,
        service,
        price: cartJson?.price,
        uid: session.uid,
        message: pendingMessage,
        status: pendingStatus,
      });
      return {
        success: true,
        tagId,
        status: pendingStatus,
        trackingCode: null,
        labelPdfUrl: null,
        price: cartJson?.price,
        message: pendingMessage,
      };
    }

    // ── Etapa 3: Obter link do PDF da etiqueta ──────────────────────────────
    let labelPdfUrl =
      checkoutJson?.purchase?.orders?.[0]?.print?.url ||
      checkoutJson?.orders?.[0]?.print?.url ||
      null;
    let trackingCode =
      checkoutJson?.purchase?.orders?.[0]?.tracking ||
      checkoutJson?.orders?.[0]?.tracking ||
      checkoutJson?.tracking ||
      cartJson?.tracking ||
      null;

    try {
      const linkRes = await fetch(`${baseUrl}/api/v0/tag/link`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orders: [tagId] }),
      });
      if (linkRes.ok) {
        const linkJson = await linkRes.json().catch(() => null);
        labelPdfUrl = linkJson?.url || linkJson?.link || labelPdfUrl;
      }
    } catch (linkErr) {
      console.warn('[SuperFrete] Aviso: não foi possível obter a URL direta da etiqueta:', linkErr);
    }

    if (!isSuperfretePaymentConfirmed(checkoutJson) && !labelPdfUrl) {
      const message = 'A SuperFrete aceitou a solicitação, mas não retornou confirmação de pagamento nem link de impressão. Confira o status no painel antes de qualquer nova tentativa.';
      await markLabelPaymentPending(orderRef, attemptId, {
        tagId,
        service,
        price: cartJson?.price,
        uid: session.uid,
        message,
        status: 'payment_unconfirmed',
      });
      return {
        success: true,
        tagId,
        status: 'payment_unconfirmed',
        trackingCode: null,
        labelPdfUrl: null,
        price: cartJson?.price,
        message,
      };
    }

    // ── Etapa 4: Persistir o resultado no pedido reservado ──────────────────
    const updateData = {
      shippingTagId: tagId,
      shippingStatus: 'released',
      shippingTrackingNumber: trackingCode || null,
      shippingLabelUrl: labelPdfUrl,
      shippingServiceId: service,
      shippingCost: Number(cartJson?.price) || null,
      shippingUpdatedAt: Timestamp.now(),
      shippingGeneratedBy: uid,
      shippingAttemptId: null,
      shippingError: null,
    };

    await getFirestore().runTransaction(async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists) throw new HttpsError('not-found', 'Pedido não encontrado.');
      const current = orderSnap.data();
      if (current.shippingAttemptId !== attemptId || current.shippingStatus !== 'processing') {
        throw new HttpsError('failed-precondition', 'A tentativa de emissão da etiqueta mudou; consulte o pedido antes de tentar novamente.');
      }
      transaction.update(orderRef, {
        ...updateData,
        version: nextOrderVersion(current),
        updatedAt: new Date().toISOString(),
      });
    });

    return {
      success: true,
      tagId,
      status: 'released',
      trackingCode,
      labelPdfUrl,
      price: cartJson?.price,
    };
}

const createSuperfreteLabel = onCall(
  { maxInstances: 5, secrets: [SUPERFRETE_SANDBOX_TOKEN] },
  handleCreateSuperfreteLabel
);

module.exports = {
  calculateSuperfreteShipping,
  createSuperfreteLabel,
  handleCalculateSuperfreteShipping,
  handleCreateSuperfreteLabel,
  isValidCpfCnpj,
  getSuperfreteHttpsErrorCode,
  isSuperfretePaymentPending,
  isSuperfretePaymentConfirmed,
};
