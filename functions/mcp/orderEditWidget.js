const { MCP_WIDGET_THEME_CSS } = require('./widgetTheme');

const ORDER_EDIT_WIDGET_URI = 'ui://luisices/order-edit/v6.html';

function normalizeExchangeItemStatusForEdit(status) {
  if (status === undefined) return undefined;
  return status === 'received' ? 'received' : 'promised';
}

function mapInitialExchangeItems(exchangeItems) {
  if (!Array.isArray(exchangeItems) || exchangeItems.length === 0) {
    return [{ name: '', quantity: 1, value: '', status: 'promised' }];
  }
  return exchangeItems.map((ex, index) => {
    const normalizedStatus = normalizeExchangeItemStatusForEdit(ex.status);
    const existingIndex = Number.isSafeInteger(ex.existingIndex) && ex.existingIndex >= 0
      ? ex.existingIndex
      : index;
    return {
      existingIndex,
      name: ex.name || '',
      quantity: Number(ex.quantity) || 1,
      value: ex.value ?? '',
      ...(normalizedStatus ? { status: normalizedStatus } : {}),
      ...(typeof ex.receivedAt === 'string' && ex.receivedAt ? { receivedAt: ex.receivedAt } : {}),
    };
  });
}

const ORDER_EDIT_WIDGET_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Editar pedido</title>
  <style>
    :root { color-scheme: light dark; font: 14px/1.45 system-ui, sans-serif; --accent: rgb(112 72 73); --accent-text: rgb(112 72 73); --surface: color-mix(in srgb, CanvasText 4%, Canvas); --border: color-mix(in srgb, CanvasText 15%, transparent); --muted: color-mix(in srgb, CanvasText 65%, transparent); --gift-bg: color-mix(in srgb, var(--accent) 12%, Canvas); --exchange-accent: rgb(124 58 237); --exchange-bg: color-mix(in srgb, var(--exchange-accent) 10%, Canvas); --exchange-border: color-mix(in srgb, var(--exchange-accent) 35%, transparent); --warning-bg: color-mix(in srgb, rgb(230 182 92) 15%, Canvas); --destructive: rgb(180 35 24); --danger-muted: rgb(163 61 61); --success-text: rgb(24 121 78); }
    @media (prefers-color-scheme: dark) { :root { --accent-text: rgb(229 196 194); } }
    body { margin: 0; padding: 18px; color: CanvasText; background: Canvas; }
    main { max-width: 820px; margin: 0 auto; }
    h2 { margin: 0; font-size: 20px; letter-spacing: -.02em; }
    h3 { margin: 0; font-size: 16px; }
    p { margin: 5px 0 14px; color: var(--muted); }
    form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    label { display: grid; gap: 6px; font-weight: 600; }
    input, textarea, select { box-sizing: border-box; width: 100%; padding: 10px 11px; border: 1px solid var(--border); border-radius: 10px; background: Canvas; color: CanvasText; font: inherit; transition: border-color .15s, box-shadow .15s; }
    input:focus, textarea:focus, select:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
    input:disabled { opacity: .65; cursor: not-allowed; background: color-mix(in srgb, CanvasText 6%, Canvas); }
    textarea { min-height: 82px; resize: vertical; }
    .wide, .actions, #message, #preview { grid-column: 1 / -1; }
    .section { padding: 15px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
    .section-exchange { border-color: var(--exchange-border); background: var(--exchange-bg); }
    .section-heading { display: flex; justify-content: space-between; gap: 12px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
    .section-heading p { margin: 3px 0 0; font-size: 12px; }
    #items-list, #exchange-items-list { display: grid; gap: 10px; }
    .item-row { padding: 12px; border: 1px solid var(--border); border-radius: 12px; background: Canvas; }
    .item-row[data-is-gift="true"] { border-color: color-mix(in srgb, var(--accent) 45%, transparent); background: var(--gift-bg); }
    .item-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 8px; }
    .item-fields { display: grid; grid-template-columns: minmax(0, 1fr) 120px 155px; gap: 10px; align-items: end; }
    .item-fields label { font-size: 12px; color: var(--muted); }
    .item-footer { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 9px; flex-wrap: wrap; }
    .gift-toggle { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600; cursor: pointer; user-select: none; }
    .gift-toggle input[type="checkbox"] { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); cursor: pointer; }
    .gift-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; color: var(--accent-text); background: color-mix(in srgb, var(--accent) 16%, Canvas); }
    .item-subtotal { text-align: right; font-weight: 700; font-size: 13px; }
    .switch-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
    .switch-copy strong { display: block; font-size: 14px; }
    .switch-copy small { color: var(--muted); font-size: 12px; }
    .switch-control { position: relative; display: inline-flex; align-items: center; cursor: pointer; }
    .switch-control input { position: absolute; opacity: 0; width: 0; height: 0; }
    .switch-track { width: 44px; height: 24px; border-radius: 999px; background: color-mix(in srgb, CanvasText 22%, Canvas); transition: background .15s; position: relative; }
    .switch-track::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: white; transition: transform .15s; box-shadow: 0 1px 2px rgba(0,0,0,.25); }
    .switch-control input:checked + .switch-track { background: var(--accent); }
    .switch-control input:checked + .switch-track::after { transform: translateX(20px); }
    .summary { display: grid; grid-template-columns: 1fr auto; gap: 7px 12px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
    .summary span { color: var(--muted); }
    .summary strong { text-align: right; }
    .summary .grand-total { color: var(--accent-text); font-size: 19px; }
    .hint { padding: 9px 11px; border-radius: 9px; background: var(--warning-bg); color: CanvasText; font-size: 12px; }
    .hint:empty { display: none; }
    .actions { display: flex; gap: 9px; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
    .actions select { width: auto; flex: 1; min-width: 180px; }
    .lifecycle-grid { display: grid; gap: 10px; margin-top: 10px; }
    .lifecycle-row { display: flex; gap: 9px; align-items: center; flex-wrap: wrap; justify-content: space-between; }
    button { padding: 10px 15px; border: 0; border-radius: 10px; color: white; background: var(--accent); font: inherit; font-weight: 650; cursor: pointer; transition: transform .12s, opacity .12s; }
    button:hover:not(:disabled) { transform: translateY(-1px); }
    button.secondary { color: CanvasText; background: color-mix(in srgb, CanvasText 10%, Canvas); }
    button.danger { color: white; background: var(--destructive); }
    button.ghost { padding: 5px 8px; color: var(--danger-muted); background: transparent; font-size: 12px; }
    button.add { color: var(--accent-text); background: color-mix(in srgb, var(--accent) 12%, Canvas); }
    button:disabled { opacity: .55; cursor: not-allowed; }
    #message { min-height: 18px; color: var(--destructive); font-weight: 500; }
    #preview { padding: 17px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
    .preview-list { display: grid; gap: 8px; margin: 14px 0; }
    .preview-item { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; padding: 10px; border: 1px solid var(--border); border-radius: 10px; background: Canvas; }
    .preview-item small { color: var(--muted); }
    .delta-up { color: var(--destructive); } .delta-down { color: var(--success-text); }
    .hidden { display: none !important; }
    @media (max-width: 600px) { body { padding: 12px; } form { grid-template-columns: 1fr; } .wide, .actions, #message, #preview { grid-column: 1; } .item-fields { grid-template-columns: 1fr 1fr; } .item-fields label:first-child { grid-column: 1 / -1; } .section { padding: 12px; } }
  </style>
  <style>${MCP_WIDGET_THEME_CSS}</style>
</head>
<body>
  <main>
    <h2 id="title">Editar pedido</h2>
    <p id="subtitle">Carregando os dados autorizados do pedido…</p>
    <div id="app"></div>
  </main>
  <script>
    const app = document.getElementById('app');
    const subtitle = document.getElementById('subtitle');
    const pending = new Map();
    let requestId = 0;
    let currentOrder = null;
    let pendingUpdate = null;
    let pendingToolName = 'update_order';
    let busy = false;

    function rpc(method, params) {
      const id = ++requestId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
      });
    }
    function callTool(name, args) {
      return rpc('tools/call', { name, arguments: args });
    }
    function resultData(response) {
      if (response?.isError) throw new Error(response.content?.[0]?.text || 'Não foi possível executar a operação.');
      if (response?.structuredContent) return response.structuredContent;
      const text = response?.content?.find((item) => item.type === 'text')?.text;
      if (text) { try { return JSON.parse(text); } catch (_) {} }
      throw new Error('O servidor retornou uma resposta inválida.');
    }
    function money(value) {
      return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value) || 0);
    }
    function escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    }
    function showError(error) {
      const node = document.getElementById('message');
      if (node) node.textContent = error?.message || 'Não foi possível completar a operação.';
    }
    function parsePrice(val) {
      if (typeof val === 'number') return Number.isFinite(val) && val >= 0 ? val : null;
      const clean = String(val ?? '').trim().replace(/^R\\$\\s*/i, '').replace(/\\s/g, '');
      let normalized;
      if (/^\\d{1,3}(?:\\.\\d{3})+,\\d{1,2}$/.test(clean)) normalized = clean.replace(/\\./g, '').replace(',', '.');
      else if (/^\\d{1,3}(?:,\\d{3})+\\.\\d{1,2}$/.test(clean)) normalized = clean.replace(/,/g, '');
      else if (/^\\d+(?:,\\d{1,2})?$/.test(clean)) normalized = clean.replace(',', '.');
      else if (/^\\d+(?:\\.\\d{1,2})?$/.test(clean)) normalized = clean;
      else if (/^\\d{1,3}(?:\\.\\d{3})+$/.test(clean)) normalized = clean.replace(/\\./g, '');
      else return null;
      const num = Number(normalized);
      return Number.isFinite(num) ? num : null;
    }
    function formatPrice(val) {
      if (val === '' || val === null || val === undefined) return '0,00';
      const num = typeof val === 'number' ? val : parsePrice(val);
      if (num === null) return String(val);
      return num.toFixed(2).replace('.', ',');
    }
    function isOrderPaid(order) {
      if (!order) return false;
      const paymentStatus = String(order.payment?.status || order.paymentStatus || '').toLowerCase().trim();
      return paymentStatus === 'paid' || order.isExchange === true || order.canArchive === true;
    }
    function canArchiveOrder(order) {
      if (!order) return false;
      if (typeof order.canArchive === 'boolean') return order.canArchive;
      return order.status === 'completed' && isOrderPaid(order);
    }
    function getArchiveIneligibleReason(order) {
      if (!order) return 'Pedido indisponível.';
      if (canArchiveOrder(order)) return null;
      const paid = isOrderPaid(order);
      if (order.status !== 'completed' && !paid) return 'Só é possível arquivar pedidos concluídos e pagos.';
      if (order.status !== 'completed') return 'Conclua o pedido antes de arquivar.';
      if (!paid) return 'Pedido concluído, mas o pagamento ainda está pendente. Quite o pagamento para arquivar.';
      return null;
    }
    function readItemRows() {
      return Array.from(document.querySelectorAll('#items-list .item-row')).map((row) => {
        const existingIndex = row.dataset.existingIndex === '' ? undefined : Number(row.dataset.existingIndex);
        const get = (field) => row.querySelector('[data-field="' + field + '"]').value;
        const isGift = row.getAttribute('data-is-gift') === 'true';
        const prevUnitPrice = row.dataset.prevPrice || '';
        return {
          existingIndex,
          name: get('name').trim(),
          quantity: Number(get('quantity')),
          unitPrice: isGift ? 0 : parsePrice(get('unitPrice')),
          isGift,
          prevUnitPrice,
        };
      });
    }
    ${normalizeExchangeItemStatusForEdit.toString()}
    ${mapInitialExchangeItems.toString()}
    function readExchangeRows() {
      return Array.from(document.querySelectorAll('#exchange-items-list .item-row')).map((row) => {
        const name = row.querySelector('[data-field="name"]').value.trim();
        const quantity = Number(row.querySelector('[data-field="quantity"]').value);
        const rawUnit = row.querySelector('[data-field="unitPrice"]').value;
        const unitPrice = rawUnit.trim() === '' ? null : parsePrice(rawUnit);
        const status = row.getAttribute('data-exchange-status') || '';
        const receivedAt = row.getAttribute('data-exchange-received-at') || '';
        const rawExistingIndex = row.getAttribute('data-exchange-existing-index');
        const parsedExistingIndex = rawExistingIndex !== null && rawExistingIndex !== '' ? Number(rawExistingIndex) : NaN;
        const existingIndex = Number.isSafeInteger(parsedExistingIndex) && parsedExistingIndex >= 0 ? parsedExistingIndex : undefined;
        return {
          ...(existingIndex !== undefined ? { existingIndex } : {}),
          name, quantity, unitPrice, rawUnitPrice: rawUnit,
          ...(status === 'promised' || status === 'received' ? { status } : {}),
          ...(receivedAt ? { receivedAt } : {}),
        };
      });
    }
    function sameItems(left, right) {
      return left.length === right.length && left.every((item, index) => {
        const other = right[index];
        return item.existingIndex === other.existingIndex && item.name.trim() === other.name.trim() &&
          Number(item.quantity) === Number(other.quantity) &&
          Boolean(item.isGift) === Boolean(other.isGift) &&
          item.unitPrice !== null && other.unitPrice !== null &&
          Math.round(Number(item.unitPrice) * 100) === Math.round(Number(other.unitPrice) * 100);
      });
    }
    function sameExchangeItems(left, right) {
      return left.length === right.length && left.every((item, index) => {
        const other = right[index];
        return item.existingIndex === other.existingIndex &&
          item.name.trim() === (other.name || '').trim() &&
          Number(item.quantity) === Number(other.quantity || 1) &&
          Math.round(Number(item.unitPrice || 0) * 100) === Math.round(Number(other.value ?? other.unitPrice ?? 0) * 100);
      });
    }
    function renderItems(items) {
      const list = document.getElementById('items-list');
      list.innerHTML = items.map((item, index) => {
        const isGift = Boolean(item.isGift);
        const unitVal = isGift ? 0 : item.unitPrice;
        return '<article class="item-row" data-existing-index="' + (item.existingIndex === undefined ? '' : escapeHtml(item.existingIndex)) + '" data-is-gift="' + (isGift ? 'true' : 'false') + '" data-prev-price="' + escapeHtml(item.prevUnitPrice || '') + '">' +
          '<div class="item-head"><strong>Item ' + (index + 1) + (isGift ? ' <span class="gift-badge">🎁 Brinde</span>' : '') + '</strong><button class="ghost remove-item" type="button" aria-label="Remover item ' + (index + 1) + '">Remover</button></div>' +
          '<div class="item-fields"><label>Produto<input data-field="name" maxlength="200" required value="' + escapeHtml(item.name) + '" placeholder="Ex.: Caixa personalizada"></label>' +
          '<label>Quantidade<input data-field="quantity" type="number" min="1" max="10000" step="1" required value="' + escapeHtml(item.quantity) + '"></label>' +
          '<label>Preço unitário<input data-field="unitPrice" inputmode="decimal" autocomplete="off" ' + (isGift ? 'disabled ' : '') + 'required value="' + escapeHtml(formatPrice(unitVal)) + '" placeholder="0,00"></label></div>' +
          '<div class="item-footer">' +
            '<label class="gift-toggle"><input type="checkbox" data-field="isGift" ' + (isGift ? 'checked' : '') + '><span>🎁 Brinde</span></label>' +
            '<div class="item-subtotal">' + (isGift ? '<span class="gift-badge">Sem valor monetário</span>' : 'Subtotal: <span data-subtotal>' + money((Number(item.quantity) || 0) * (Number(unitVal) || 0)) + '</span>') + '</div>' +
          '</div></article>';
      }).join('');
      list.querySelectorAll('.remove-item').forEach((button) => button.addEventListener('click', () => {
        const rows = readItemRows();
        rows.splice(Array.from(list.children).indexOf(button.closest('.item-row')), 1);
        renderItems(rows);
        updateItemSummary();
      }));
      list.querySelectorAll('[data-field="isGift"]').forEach((checkbox) => {
        checkbox.addEventListener('change', () => {
          const row = checkbox.closest('.item-row');
          const priceInput = row.querySelector('[data-field="unitPrice"]');
          const isGift = checkbox.checked;
          row.setAttribute('data-is-gift', isGift ? 'true' : 'false');
          if (isGift) {
            row.dataset.prevPrice = priceInput.value;
            priceInput.value = '0,00';
            priceInput.disabled = true;
          } else {
            priceInput.disabled = false;
            priceInput.value = row.dataset.prevPrice && row.dataset.prevPrice !== '0,00' ? row.dataset.prevPrice : '0,00';
            row.dataset.prevPrice = '';
          }
          renderItems(readItemRows());
          updateItemSummary();
        });
      });
      list.querySelectorAll('input:not([type="checkbox"])').forEach((input) => input.addEventListener('input', updateItemSummary));
      updateItemSummary();
    }
    function renderExchangeItems(items) {
      const list = document.getElementById('exchange-items-list');
      if (!list) return;
      list.innerHTML = items.map((item, index) => {
        const qty = Number(item.quantity) || 1;
        const val = item.value ?? item.unitPrice ?? '';
        const numVal = parsePrice(val) ?? 0;
        const exStatus = item.status === 'promised' || item.status === 'received' ? item.status : '';
        const exReceivedAt = typeof item.receivedAt === 'string' ? item.receivedAt : '';
        const exExistingIndex = Number.isSafeInteger(item.existingIndex) && item.existingIndex >= 0 ? item.existingIndex : undefined;
        return '<article class="item-row"' +
          (exExistingIndex !== undefined ? ' data-exchange-existing-index="' + escapeHtml(exExistingIndex) + '"' : '') +
          (exStatus ? ' data-exchange-status="' + escapeHtml(exStatus) + '"' : '') +
          (exReceivedAt ? ' data-exchange-received-at="' + escapeHtml(exReceivedAt) + '"' : '') + '>' +
          '<div class="item-head"><strong>' + (exStatus === 'received' ? 'Item recebido ' : 'Item combinado ') + (index + 1) + '</strong><button class="ghost remove-exchange-item" type="button">Remover</button></div>' +
          '<div class="item-fields"><label>Item da permuta<input data-field="name" maxlength="200" value="' + escapeHtml(item.name || '') + '" placeholder="Ex.: Artes para redes sociais"></label>' +
          '<label>Quantidade<input data-field="quantity" type="number" min="1" max="10000" step="1" value="' + escapeHtml(qty) + '"></label>' +
          '<label>Valor est. (R$)<input data-field="unitPrice" inputmode="decimal" autocomplete="off" value="' + escapeHtml(val === '' ? '' : formatPrice(val)) + '" placeholder="0,00"></label></div>' +
          '<div class="item-footer"><span></span><div class="item-subtotal">Subtotal est.: <span data-ex-subtotal>' + money(qty * numVal) + '</span></div></div></article>';
      }).join('');
      list.querySelectorAll('.remove-exchange-item').forEach((button) => button.addEventListener('click', () => {
        const rows = readExchangeRows();
        rows.splice(Array.from(list.children).indexOf(button.closest('.item-row')), 1);
        renderExchangeItems(rows.map((r) => ({
          ...(r.existingIndex !== undefined ? { existingIndex: r.existingIndex } : {}),
          name: r.name, quantity: r.quantity || 1, value: r.rawUnitPrice,
          ...(r.status ? { status: r.status } : {}),
          ...(r.receivedAt ? { receivedAt: r.receivedAt } : {}),
        })));
        updateExchangeSummary();
      }));
      list.querySelectorAll('input').forEach((input) => input.addEventListener('input', updateExchangeSummary));
      const addExBtn = document.getElementById('add-exchange-item');
      if (addExBtn) addExBtn.disabled = items.length >= 20;
      updateExchangeSummary();
    }
    function updateExchangeSummary() {
      const rows = readExchangeRows();
      let estCents = 0;
      rows.forEach((item, index) => {
        const row = document.querySelectorAll('#exchange-items-list .item-row')[index];
        const qty = Number.isSafeInteger(item.quantity) && item.quantity >= 1 ? item.quantity : 0;
        const unit = item.unitPrice !== null ? item.unitPrice : 0;
        const subCents = Math.round(unit * 100) * qty;
        estCents += subCents;
        const subEl = row?.querySelector('[data-ex-subtotal]');
        if (subEl) subEl.textContent = money(subCents / 100);
        const rmBtn = row?.querySelector('.remove-exchange-item');
        if (rmBtn) rmBtn.disabled = rows.length <= 1;
      });
      const estEl = document.getElementById('exchange-estimated-total');
      if (estEl) estEl.textContent = money(estCents / 100);
    }
    function updateItemSummary() {
      const rows = readItemRows();
      const isExchange = Boolean(document.getElementById('is-exchange')?.checked);
      let totalCents = 0;
      let quantity = 0;
      let valid = true;
      rows.forEach((item, index) => {
        const row = document.querySelectorAll('#items-list .item-row')[index];
        const lineValid = item.name.length > 0 && Number.isSafeInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 10000 && item.unitPrice !== null && item.unitPrice >= 0 && item.unitPrice <= 1000000;
        if (!lineValid) valid = false;
        const subtotalCents = lineValid ? (item.isGift ? 0 : Math.round(item.unitPrice * 100) * item.quantity) : 0;
        totalCents += subtotalCents;
        quantity += lineValid ? item.quantity : 0;
        const subEl = row?.querySelector('[data-subtotal]');
        if (subEl) subEl.textContent = money(subtotalCents / 100);
        const rmBtn = row?.querySelector('.remove-item');
        if (rmBtn) rmBtn.disabled = rows.length <= 1;
      });
      const total = isExchange ? 0 : totalCents / 100;
      const hasGiftItem = rows.some((r) => r.isGift);
      const hasChargedItem = rows.some((r) => !r.isGift && (r.unitPrice ?? 0) > 0);
      const giftOnlyBlocked = !isExchange && hasGiftItem && !hasChargedItem;

      document.getElementById('items-count').textContent = rows.length + (rows.length === 1 ? ' produto' : ' produtos');
      document.getElementById('items-quantity').textContent = quantity + (quantity === 1 ? ' unidade' : ' unidades');
      document.getElementById('items-total').textContent = isExchange ? 'R$ 0,00 (Permuta)' : money(total);
      const change = Math.round((total - Number(currentOrder?.totalPrice || 0)) * 100) / 100;
      const delta = document.getElementById('items-delta');
      delta.textContent = change === 0 ? 'Sem alteração no total atual' : (change > 0 ? 'Aumento de ' : 'Redução de ') + money(Math.abs(change));
      delta.className = change > 0 ? 'delta-up' : change < 0 ? 'delta-down' : '';
      document.getElementById('item-validation').textContent = rows.length > 20
        ? 'O pedido aceita no máximo 20 produtos.'
        : quantity > 100000 ? 'A soma das quantidades não pode passar de 100.000.'
          : !Number.isSafeInteger(totalCents) || totalCents > 1000000000 ? 'O total do pedido não pode ultrapassar R$ 10.000.000,00.'
          : giftOnlyBlocked ? 'Pedidos com brinde devem ter pelo menos um item cobrado.'
          : !valid ? 'Revise nome, quantidade e preço unitário de cada item.' : '';
      return {
        rows,
        total,
        quantity,
        giftOnlyBlocked,
        valid: valid && !giftOnlyBlocked && Number.isSafeInteger(totalCents) && totalCents <= 1000000000 && rows.length > 0 && rows.length <= 20 && quantity <= 100000,
      };
    }
    function renderForm(order) {
      currentOrder = order;
      pendingUpdate = null;
      pendingToolName = 'update_order';
      document.getElementById('title').textContent = 'Editar pedido ' + order.orderNumber;
      subtitle.textContent = order.customerName ? 'Cliente: ' + order.customerName : 'Revise os dados do pedido.';
      const hasStructuredItems = Array.isArray(order.items) && order.items.length > 0;
      const initialItems = hasStructuredItems ? order.items.map((item) => ({
        existingIndex: item.existingIndex, name: item.name, quantity: item.quantity, unitPrice: item.isGift ? 0 : item.unitPrice, isGift: item.isGift === true,
      })) : [{
        name: order.productName || '', quantity: Number(order.quantity) || 1,
        unitPrice: Math.round((Number(order.totalPrice || 0) / (Number(order.quantity) || 1)) * 100) / 100,
        isGift: false,
      }];
      const baselineItems = initialItems.map((item) => ({ ...item }));
      const initialIsExchange = Boolean(order.isExchange);
      const initialExchangeItems = mapInitialExchangeItems(order.exchangeItems);
      const baselineExchangeItems = (Array.isArray(order.exchangeItems) ? order.exchangeItems : []).map((ex, index) => {
        const normalizedStatus = normalizeExchangeItemStatusForEdit(ex.status);
        const existingIndex = Number.isSafeInteger(ex.existingIndex) && ex.existingIndex >= 0
          ? ex.existingIndex
          : index;
        return {
          existingIndex,
          name: ex.name || '', quantity: Number(ex.quantity) || 1, value: ex.value ?? 0,
          ...(normalizedStatus ? { status: normalizedStatus } : {}),
          ...(typeof ex.receivedAt === 'string' && ex.receivedAt ? { receivedAt: ex.receivedAt } : {}),
        };
      });
      const archiveAllowed = canArchiveOrder(order);
      const archiveGateReason = getArchiveIneligibleReason(order);

      app.innerHTML = '<form id="edit-form">' +
        '<label>Cliente<input name="customerName" maxlength="200" value="' + escapeHtml(order.customerName) + '"></label>' +
        '<label>Telefone / WhatsApp<input name="customerPhone" maxlength="50" value="' + escapeHtml(order.customerPhone) + '"></label>' +
        '<section class="wide section"><div class="section-heading"><div><h3>Itens do pedido</h3><p>Edite quantidades, preços e brindes. Os subtotais e o total são atualizados na hora.</p></div><button class="add" id="add-item" type="button">＋ Adicionar item</button></div>' +
        (!hasStructuredItems ? '<div class="hint">Este pedido ainda não tem itens detalhados. O produto e o preço abaixo são uma sugestão baseada no pedido atual; ao salvar os itens, o total será recalculado.</div>' : '') +
        '<div id="items-list"></div><div id="item-validation" role="alert" class="hint" style="margin-top:10px"></div>' +
        '<div class="summary"><span>Produtos</span><strong id="items-count"></strong><span>Quantidade total</span><strong id="items-quantity"></strong><span>Novo total</span><strong id="items-total" class="grand-total"></strong><span>Variação</span><strong id="items-delta"></strong></div></section>' +
        '<div class="wide switch-row">' +
          '<div class="switch-copy"><strong>Permuta / Parceria</strong><small>Sem cobrança monetária</small></div>' +
          '<label class="switch-control"><input id="is-exchange" type="checkbox" ' + (initialIsExchange ? 'checked' : '') + '><span class="switch-track"></span></label>' +
        '</div>' +
        '<section id="exchange-section" class="wide section section-exchange ' + (initialIsExchange ? '' : 'hidden') + '">' +
          '<div class="section-heading"><div><h3>O que você recebe em troca</h3><p>Itens ou serviços recebidos na permuta.</p></div><button class="add" id="add-exchange-item" type="button">＋ Adicionar item</button></div>' +
          '<div id="exchange-items-list"></div>' +
          '<div class="summary"><span>Valor estimado da permuta</span><strong id="exchange-estimated-total"></strong></div>' +
          '<label style="margin-top:12px">Observações da permuta<textarea name="exchangeNotes" maxlength="1000" placeholder="Ex.: artes para redes sociais em troca de impressões...">' + escapeHtml(order.exchangeNotes || '') + '</textarea></label>' +
        '</section>' +
        '<label>Prazo de entrega<input name="deliveryDate" type="date" value="' + escapeHtml(String(order.deliveryDate || '').slice(0, 10)) + '"></label>' +
        '<label>Tema<input name="theme" maxlength="200" value="' + escapeHtml(order.theme) + '"></label>' +
        '<section class="wide section"><h3>Etapa da produção e ações</h3><p>As etapas avançam na ordem do fluxo.</p>' +
          '<div class="lifecycle-grid">' +
            '<div class="actions"><select id="next-status"></select><button id="status-preview" type="button">Revisar etapa</button></div>' +
            '<div class="lifecycle-row">' +
              '<div style="display:flex;gap:8px;align-items:center;flex:1;min-width:220px"><input id="cancel-reason" maxlength="300" placeholder="Motivo do cancelamento (opcional)" ' + (order.status === 'cancelled' ? 'disabled' : '') + '><button id="cancel-order-btn" class="danger" type="button" ' + (order.status === 'cancelled' ? 'disabled' : '') + '>' + (order.status === 'cancelled' ? 'Pedido cancelado' : 'Cancelar pedido') + '</button></div>' +
              (order.isArchived
                ? '<button id="unarchive-order-btn" class="secondary" type="button">Desarquivar pedido</button>'
                : '<button id="archive-order-btn" class="secondary" type="button" ' + (archiveAllowed ? '' : 'disabled') + '>Arquivar pedido</button>') +
            '</div>' +
            (!order.isArchived && !archiveAllowed ? '<div class="hint">' + escapeHtml(archiveGateReason) + '</div>' : '') +
          '</div>' +
        '</section>' +
        '<label class="wide">Observações<textarea name="notes" maxlength="1000">' + escapeHtml(order.notes) + '</textarea></label>' +
        '<div id="message" role="alert"></div><div class="actions"><button id="preview-button" type="submit">Revisar alterações</button></div>' +
        '</form>';
      const form = document.getElementById('edit-form');
      renderItems(initialItems);
      renderExchangeItems(initialExchangeItems);
      document.getElementById('add-item').onclick = () => {
        const rows = readItemRows();
        if (rows.length >= 20) return showError(new Error('O pedido aceita no máximo 20 produtos.'));
        rows.push({ name: '', quantity: 1, unitPrice: 0, isGift: false });
        renderItems(rows);
        document.querySelector('#items-list .item-row:last-child [data-field="name"]').focus();
      };
      document.getElementById('add-exchange-item').onclick = () => {
        const rows = readExchangeRows();
        if (rows.length >= 20) return showError(new Error('A permuta aceita no máximo 20 itens.'));
        rows.push({ name: '', quantity: 1, unitPrice: null, rawUnitPrice: '', status: 'promised' });
        renderExchangeItems(rows.map((r) => ({
          ...(r.existingIndex !== undefined ? { existingIndex: r.existingIndex } : {}),
          name: r.name, quantity: r.quantity || 1, value: r.rawUnitPrice,
          ...(r.status ? { status: r.status } : {}),
          ...(r.receivedAt ? { receivedAt: r.receivedAt } : {}),
        })));
        document.querySelector('#exchange-items-list .item-row:last-child [data-field="name"]').focus();
      };
      document.getElementById('is-exchange').addEventListener('change', (e) => {
        document.getElementById('exchange-section').classList.toggle('hidden', !e.target.checked);
        updateItemSummary();
      });

      const statusSelect = document.getElementById('next-status');
      const nextStatuses = { pending: [{ value: 'in-progress', label: 'Em produção' }], 'in-progress': [{ value: 'completed', label: 'Concluído' }], completed: [], cancelled: [] };
      const statusLabels = { pending: 'Pendente', 'in-progress': 'Em produção', completed: 'Concluído', cancelled: 'Cancelado' };
      const statusOptions = nextStatuses[order.status] || [];
      statusSelect.innerHTML = '<option value="">Etapa atual: ' + escapeHtml(statusLabels[order.status] || order.status) + '</option>' + statusOptions.map((item) => '<option value="' + item.value + '">' + item.label + '</option>').join('');
      const statusButton = document.getElementById('status-preview');
      statusButton.disabled = statusOptions.length === 0;
      statusButton.onclick = async () => {
        const targetStatus = statusSelect.value;
        if (!targetStatus || busy) return;
        const args = { orderNumber: order.orderNumber, status: targetStatus, expectedVersion: order.version, idempotencyKey: 'mcp-order-status-' + crypto.randomUUID(), confirmed: false };
        await submitPreview(args, 'update_order_status');
      };

      const cancelBtn = document.getElementById('cancel-order-btn');
      if (cancelBtn && !cancelBtn.disabled) {
        cancelBtn.onclick = async () => {
          if (busy) return;
          const cancelReason = String(document.getElementById('cancel-reason')?.value || '').trim();
          const args = {
            orderNumber: order.orderNumber,
            status: 'cancelled',
            ...(cancelReason ? { cancelReason } : {}),
            expectedVersion: order.version,
            idempotencyKey: 'mcp-order-cancel-' + crypto.randomUUID(),
            confirmed: false,
          };
          await submitPreview(args, 'update_order_status');
        };
      }

      const archiveBtn = document.getElementById('archive-order-btn');
      if (archiveBtn && !archiveBtn.disabled) {
        archiveBtn.onclick = async () => {
          if (busy) return;
          const args = {
            orderNumber: order.orderNumber,
            expectedVersion: order.version,
            idempotencyKey: 'mcp-order-archive-' + crypto.randomUUID(),
            confirmed: false,
          };
          await submitPreview(args, 'archive_order');
        };
      }

      const unarchiveBtn = document.getElementById('unarchive-order-btn');
      if (unarchiveBtn) {
        unarchiveBtn.onclick = async () => {
          if (busy) return;
          const args = {
            orderNumber: order.orderNumber,
            expectedVersion: order.version,
            idempotencyKey: 'mcp-order-unarchive-' + crypto.randomUUID(),
            confirmed: false,
          };
          await submitPreview(args, 'unarchive_order');
        };
      }

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(form);
        const args = { orderNumber: order.orderNumber, expectedVersion: order.version, idempotencyKey: 'mcp-order-edit-' + crypto.randomUUID(), confirmed: false };
        const value = (name) => String(data.get(name) || '').trim();
        const isExchange = Boolean(document.getElementById('is-exchange')?.checked);
        const itemSummary = updateItemSummary();
        if (itemSummary.giftOnlyBlocked) return showError(new Error('Pedidos com brinde devem ter pelo menos um item cobrado.'));
        const itemRowsChanged = !sameItems(itemSummary.rows, baselineItems);
        if (itemRowsChanged) {
          if (!itemSummary.valid) return showError(new Error('Corrija os itens destacados antes de continuar.'));
          args.items = itemSummary.rows.map((item) => ({
            name: item.name, quantity: item.quantity, unitPrice: item.isGift ? 0 : item.unitPrice,
            ...(item.isGift ? { isGift: true } : {}),
            ...(item.existingIndex !== undefined ? { existingIndex: item.existingIndex } : {}),
          }));
        }
        if (isExchange !== initialIsExchange) args.isExchange = isExchange;
        const exchangeRows = isExchange ? readExchangeRows().filter((r) => r.name.length > 0) : [];
        if (isExchange) {
          const invalidEx = readExchangeRows().some((r) => (r.name || r.rawUnitPrice.trim()) && (!r.name || !Number.isSafeInteger(r.quantity) || r.quantity < 1 || r.quantity > 10000 || (r.rawUnitPrice.trim() && r.unitPrice === null)));
          if (invalidEx || exchangeRows.length > 20) return showError(new Error('Confira os itens recebidos na permuta.'));
          if (!sameExchangeItems(exchangeRows, baselineExchangeItems) || isExchange !== initialIsExchange) {
            args.exchangeItems = exchangeRows.map((ex) => ({
              ...(ex.existingIndex !== undefined ? { existingIndex: ex.existingIndex } : {}),
              name: ex.name, quantity: ex.quantity,
              ...(ex.unitPrice !== null ? { value: ex.unitPrice } : {}),
              ...(ex.status ? { status: ex.status } : {}),
              ...(ex.receivedAt ? { receivedAt: ex.receivedAt } : {}),
            }));
          }
          const exNotes = value('exchangeNotes');
          if (exNotes !== String(order.exchangeNotes || '')) args.exchangeNotes = exNotes;
        }
        const customerName = value('customerName');
        if (customerName !== order.customerName) args.customerName = customerName;
        const customerPhone = value('customerPhone');
        if (customerPhone !== order.customerPhone) args.customerPhone = customerPhone;
        const deliveryDate = value('deliveryDate');
        if (deliveryDate && deliveryDate !== String(order.deliveryDate || '').slice(0, 10)) args.deliveryDate = deliveryDate;
        const theme = value('theme');
        if (theme !== String(order.theme || '')) args.theme = theme;
        const notes = value('notes');
        if (notes !== String(order.notes || '')) args.notes = notes;
        if (Object.keys(args).every((key) => ['orderNumber', 'expectedVersion', 'idempotencyKey', 'confirmed'].includes(key))) return showError(new Error('Nenhuma alteração foi feita.'));
        await submitPreview(args);
      });
    }
    async function submitPreview(args, toolName = 'update_order') {
      busy = true;
      try {
        const response = await callTool(toolName, args);
        const result = resultData(response);
        if (!result.requiresConfirmation) throw new Error(result.message || 'A prévia não foi retornada.');
        pendingUpdate = args;
        pendingToolName = toolName;
        renderPreview(result.preview || args);
      } catch (error) { showError(error); }
      finally { busy = false; }
    }
    function renderPreview(preview) {
      const pricing = preview.pricing;
      app.innerHTML = '<section id="preview"><h3>Confira antes de salvar</h3><p>Pedido ' + escapeHtml(preview.orderNumber || currentOrder?.orderNumber) + ' — ' + escapeHtml(preview.customerName || currentOrder?.customerName) + '</p><div id="preview-content"></div><div class="actions"><button id="back" class="secondary" type="button">Voltar e ajustar</button><button id="confirm" type="button">Confirmar e salvar</button></div><div id="message" role="alert"></div></section>';
      const content = document.getElementById('preview-content');
      const exPreviewItems = Array.isArray(preview.changes?.exchangeItems)
        ? preview.changes.exchangeItems
        : (Array.isArray(pendingUpdate?.exchangeItems) ? pendingUpdate.exchangeItems : null);
      const exchangeHtml = exPreviewItems !== null
        ? ('<h4 style="margin:12px 0 6px">Itens recebidos na permuta</h4><div class="preview-list">' +
          (exPreviewItems.length > 0
            ? exPreviewItems.map((ex) => {
                const qty = Number(ex.quantity) || 1;
                const val = ex.value ?? ex.unitPrice;
                const hasVal = val !== undefined && val !== null && val !== '';
                return '<article class="preview-item"><strong>' + escapeHtml(ex.name || 'Item') + '</strong><span>' + (hasVal ? money(qty * Number(val)) : 'Sem valor est.') + '</span><small>' + escapeHtml(qty) + ' un.' + (hasVal ? ' × ' + money(val) : '') + '</small></article>';
              }).join('')
            : '<div class="preview-item"><strong>Itens recebidos na permuta</strong><span>Nenhum</span></div>') +
          '</div>')
        : '';
      if (pendingToolName === 'archive_order' || pendingToolName === 'unarchive_order') {
        const actionLabel = pendingToolName === 'archive_order' ? 'Arquivar pedido' : 'Desarquivar pedido';
        content.innerHTML = '<div class="preview-item"><span>Ação</span><strong>' + actionLabel + '</strong><span>Pedido</span><strong>' + escapeHtml(preview.orderNumber || currentOrder?.orderNumber) + '</strong></div>';
      } else if (preview.fromStatus || pendingToolName === 'update_order_status') {
        content.innerHTML = '<div class="preview-item"><span>Etapa atual</span><strong>' + escapeHtml(preview.fromStatus || currentOrder?.status) + '</strong><span>Nova etapa</span><strong>' + escapeHtml(preview.toStatus || pendingUpdate?.status) + '</strong>' + (pendingUpdate?.cancelReason ? '<small>Motivo: ' + escapeHtml(pendingUpdate.cancelReason) + '</small>' : '') + '</div>';
      } else if (preview.itemChanges) {
        const labels = { updated: 'Alterado', added: 'Adicionado', unchanged: 'Sem alteração' };
        const cards = preview.itemChanges.changed.map((entry) => {
          const before = entry.before;
          const after = entry.after;
          const status = labels[entry.action] || 'Alterado';
          return '<article class="preview-item"><strong>' + escapeHtml(after.name) + (after.isGift ? ' <span class="gift-badge">🎁 Brinde</span>' : '') + '</strong><span>' + status + '</span>' +
            '<small>Antes: ' + (before ? escapeHtml(before.quantity + ' un. × ' + money(before.unitPrice) + ' = ' + money(before.subtotal)) : 'Novo item') + '</small>' +
            '<small>Depois: ' + escapeHtml(after.quantity + ' un. × ' + money(after.unitPrice) + ' = ' + money(after.subtotal)) + '</small>' +
            (entry.metadataPreserved ? '<small>Dados adicionais do item serão preservados.</small>' : '') + '</article>';
        }).join('');
        const removed = preview.itemChanges.removed.map((item) => '<article class="preview-item"><strong>' + escapeHtml(item.name) + '</strong><span>Removido</span><small>' + escapeHtml(item.quantity + ' un. × ' + money(item.unitPrice) + ' = ' + money(item.subtotal)) + '</small></article>').join('');
        const exchangeMetaRows = [
          ...(preview.changes?.isExchange !== undefined
            ? [['Permuta / Parceria', preview.changes.isExchange ? 'Sim' : 'Não']]
            : (pendingUpdate?.isExchange !== undefined ? [['Permuta / Parceria', pendingUpdate.isExchange ? 'Sim' : 'Não']] : [])),
          ...(preview.changes?.exchangeNotes !== undefined
            ? [['Observações da permuta', preview.changes.exchangeNotes || '—']]
            : (pendingUpdate?.exchangeNotes !== undefined ? [['Observações da permuta', pendingUpdate.exchangeNotes || '—']] : [])),
        ].map(([label, val]) => '<div class="preview-item"><strong>' + escapeHtml(label) + '</strong><span>' + escapeHtml(val) + '</span></div>').join('');
        const oldTotal = Number(currentOrder?.totalPrice) || 0;
        const newTotal = Number(pricing?.totalPrice ?? preview.changes?.price) || 0;
        const delta = Math.round((newTotal - oldTotal) * 100) / 100;
        const difference = delta === 0 ? 'O total permanece igual.' : (delta > 0 ? 'Aumento de ' : 'Redução de ') + money(Math.abs(delta)) + '.';
        content.innerHTML = '<h3>Itens atualizados</h3><div class="preview-list">' + cards + removed + '</div>' +
          (exchangeMetaRows ? '<div class="preview-list">' + exchangeMetaRows + '</div>' : '') +
          exchangeHtml +
          '<div class="summary"><span>Total atual</span><strong>' + money(oldTotal) + '</strong><span>Novo total</span><strong class="grand-total">' + money(newTotal) + '</strong><span>Variação</span><strong class="' + (delta > 0 ? 'delta-up' : delta < 0 ? 'delta-down' : '') + '">' + escapeHtml(difference) + '</strong></div>';
      } else {
        const labels = { customerName: 'Cliente', customerPhone: 'Telefone', productName: 'Produto', quantity: 'Quantidade', deliveryDate: 'Prazo de entrega', theme: 'Tema', notes: 'Observações', isExchange: 'Permuta / Parceria', exchangeNotes: 'Observações da permuta' };
        const rows = Object.entries(preview.changes || {}).filter(([key]) => key !== 'price' && key !== 'items' && key !== 'exchangeItems').map(([key, value]) =>
          '<div class="preview-item"><strong>' + escapeHtml(labels[key] || key) + '</strong><span>' + escapeHtml(value == null ? '—' : typeof value === 'boolean' ? (value ? 'Sim' : 'Não') : String(value)) + '</span></div>').join('');
        content.innerHTML = (rows ? '<div class="preview-list">' + rows + '</div>' : '') + exchangeHtml + (pricing ? '<div class="summary"><span>Novo total</span><strong class="grand-total">' + money(pricing.totalPrice) + '</strong>' + (pricing.unitPrice !== undefined ? '<span>Preço por unidade</span><strong>' + money(pricing.unitPrice) + '</strong>' : '') + '</div>' : '');
      }
      document.getElementById('back').onclick = () => renderForm(currentOrder);
      document.getElementById('confirm').onclick = async () => {
        if (!pendingUpdate || busy) return;
        busy = true;
        const button = document.getElementById('confirm');
        button.disabled = true;
        try {
          const response = await callTool(pendingToolName, { ...pendingUpdate, confirmed: true });
          const result = resultData(response);
          if (!result.success) throw new Error(result.message || 'O pedido não foi salvo.');
          app.innerHTML = '<section id="preview"><h3>Pedido atualizado</h3><p>' + escapeHtml(result.orderNumber || currentOrder?.orderNumber) + ' — nova versão ' + escapeHtml(result.version || '') + '.</p></section>';
          subtitle.textContent = result.message || 'As alterações foram salvas no Luisices.';
        } catch (error) { showError(error); button.disabled = false; }
        finally { busy = false; }
      };
    }
    function renderOutput(output) {
      const data = output?.structuredContent || output;
      if (data?.order) renderForm(data.order);
      else if (data?.state === 'editing' && data.order) renderForm(data.order);
      else if (data?.preview) renderPreview(data.preview);
      else if (data?.success) { app.textContent = 'Pedido atualizado: ' + (data.orderNumber || ''); }
    }
    window.addEventListener('message', (event) => {
      if (event.source !== window.parent) return;
      const message = event.data;
      if (!message || message.jsonrpc !== '2.0') return;
      if (message.id !== undefined && pending.has(message.id)) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) item.reject(new Error(message.error.message || 'Falha na chamada MCP.'));
        else item.resolve(message.result);
      } else if (message.method === 'ui/notifications/tool-result') {
        renderOutput(message.params || {});
      }
    });
    rpc('ui/initialize', {
      appInfo: { name: 'luisices-order-edit', version: '6.0.0' },
      appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
      protocolVersion: '2026-01-26',
    }).then(async (initResult) => {
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
      if (initResult?.hostContext?.availableDisplayModes?.includes('fullscreen')) {
        try { await rpc('ui/request-display-mode', { mode: 'fullscreen' }); } catch (_) {}
      }
    }).catch(showError);
  </script>
</body>
</html>`;

module.exports = {
  ORDER_EDIT_WIDGET_HTML,
  ORDER_EDIT_WIDGET_URI,
  mapInitialExchangeItems,
};
