const ORDER_CREATE_WIDGET_URI = 'ui://luisices/order-create/v6.html';
const { MCP_WIDGET_THEME_CSS } = require('./widgetTheme');

const ORDER_CREATE_WIDGET_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Novo pedido</title>
  <style>
    :root { color-scheme: light dark; font: 14px/1.45 system-ui, sans-serif; --accent: rgb(112 72 73); --accent-text: rgb(112 72 73); --surface: color-mix(in srgb, CanvasText 4%, Canvas); --border: color-mix(in srgb, CanvasText 15%, transparent); --muted: color-mix(in srgb, CanvasText 65%, transparent); --gift-bg: color-mix(in srgb, var(--accent) 12%, Canvas); --exchange-accent: rgb(124 58 237); --exchange-bg: color-mix(in srgb, var(--exchange-accent) 10%, Canvas); --exchange-border: color-mix(in srgb, var(--exchange-accent) 35%, transparent); --warning-bg: color-mix(in srgb, rgb(230 182 92) 18%, Canvas); --danger-muted: rgb(163 61 61); --destructive: rgb(180 35 24); }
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
    textarea { min-height: 78px; resize: vertical; }
    .wide, .actions, #message, #preview { grid-column: 1 / -1; }
    .section { padding: 15px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
    .section-exchange { border-color: var(--exchange-border); background: var(--exchange-bg); }
    .section-heading { display: flex; justify-content: space-between; gap: 12px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
    .section-heading p { margin: 3px 0 0; font-size: 12px; }
    #items-list, #exchange-items-list { display: grid; gap: 10px; }
    .item-row { padding: 12px; border: 1px solid var(--border); border-radius: 12px; background: Canvas; }
    .item-row[data-is-gift="true"] { border-color: color-mix(in srgb, var(--accent) 45%, transparent); background: var(--gift-bg); }
    .item-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 8px; }
    .item-fields { display: grid; grid-template-columns: minmax(0, 1fr) 110px 150px; gap: 10px; align-items: end; }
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
    .payment-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 10px; }
    .summary { display: grid; grid-template-columns: 1fr auto; gap: 7px 12px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
    .summary span { color: var(--muted); }
    .summary strong { text-align: right; }
    .summary .grand-total { color: var(--accent-text); font-size: 19px; }
    .hint { padding: 9px 11px; border-radius: 9px; background: var(--warning-bg); color: CanvasText; font-size: 12px; }
    .hint:empty { display: none; }
    .actions { display: flex; gap: 9px; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
    button { padding: 10px 15px; border: 0; border-radius: 10px; color: white; background: var(--accent); font: inherit; font-weight: 650; cursor: pointer; transition: transform .12s, opacity .12s; }
    button:hover:not(:disabled) { transform: translateY(-1px); }
    button.secondary { color: CanvasText; background: color-mix(in srgb, CanvasText 10%, Canvas); }
    button.ghost { padding: 5px 8px; color: var(--danger-muted); background: transparent; font-size: 12px; }
    button.add { color: var(--accent-text); background: color-mix(in srgb, var(--accent) 14%, Canvas); }
    button:disabled { opacity: .55; cursor: not-allowed; }
    #message { min-height: 18px; color: var(--destructive); font-weight: 500; }
    #preview { padding: 17px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
    .preview-list { display: grid; gap: 8px; margin: 14px 0; }
    .preview-item { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; padding: 10px; border: 1px solid var(--border); border-radius: 10px; background: Canvas; }
    .preview-item small { color: var(--muted); }
    .hidden { display: none !important; }
    @media (max-width: 600px) {
      body { padding: 12px; }
      form, .payment-grid { grid-template-columns: 1fr; }
      .wide, .actions, #message, #preview { grid-column: 1; }
      .item-fields { grid-template-columns: 1fr 1fr; }
      .item-fields label:first-child { grid-column: 1 / -1; }
      .section { padding: 12px; }
    }
  </style>
  <style>${MCP_WIDGET_THEME_CSS}</style>
</head>
<body>
  <main>
    <h2 id="title">Novo pedido</h2>
    <p id="subtitle">Preencha os dados do cliente, itens e pagamento para revisar antes de criar.</p>
    <div id="app"></div>
  </main>
  <script>
    const app = document.getElementById('app');
    const subtitle = document.getElementById('subtitle');
    const pending = new Map();
    let requestId = 0;
    let busy = false;
    let pendingArgs = null;
    let formState = {
      customerName: '',
      customerPhone: '',
      deliveryDate: '',
      theme: '',
      notes: '',
      tagsText: '',
      isExchange: false,
      exchangeNotes: '',
      paymentMethod: '',
      paidAmount: '',
      items: [{ name: '', quantity: 1, unitPrice: '', isGift: false }],
      exchangeItems: [{ name: '', quantity: 1, unitPrice: '' }],
    };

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
    function clearError() {
      const node = document.getElementById('message');
      if (node) node.textContent = '';
    }
    function parsePrice(val) {
      if (typeof val === 'number') return Number.isFinite(val) && val >= 0 ? val : null;
      const clean = String(val ?? '').trim().replace(/^R\\$\\s*/i, '').replace(/\\s/g, '');
      if (!clean) return null;
      let normalized;
      if (/^\\d{1,3}(?:\\.\\d{3})+,\\d{1,2}$/.test(clean)) normalized = clean.replace(/\\./g, '').replace(',', '.');
      else if (/^\\d{1,3}(?:,\\d{3})+\\.\\d{1,2}$/.test(clean)) normalized = clean.replace(/,/g, '');
      else if (/^\\d+(?:,\\d{1,2})?$/.test(clean)) normalized = clean.replace(',', '.');
      else if (/^\\d+(?:\\.\\d{1,2})?$/.test(clean)) normalized = clean;
      else if (/^\\d{1,3}(?:\\.\\d{3})+$/.test(clean)) normalized = clean.replace(/\\./g, '');
      else return null;
      const num = Number(normalized);
      return Number.isFinite(num) && num >= 0 ? num : null;
    }
    function formatPrice(val) {
      if (val === '' || val === null || val === undefined) return '';
      const num = typeof val === 'number' ? val : parsePrice(val);
      if (num === null) return String(val);
      return num.toFixed(2).replace('.', ',');
    }
    function readItemRows() {
      return Array.from(document.querySelectorAll('#items-list .item-row')).map((row) => {
        const name = row.querySelector('[data-field="name"]').value.trim();
        const quantity = Number(row.querySelector('[data-field="quantity"]').value);
        const isGift = row.getAttribute('data-is-gift') === 'true';
        const rawUnit = row.querySelector('[data-field="unitPrice"]').value;
        const unitPrice = isGift ? 0 : (rawUnit.trim() === '' ? 0 : parsePrice(rawUnit));
        const prevUnitPrice = row.dataset.prevPrice || '';
        return { name, quantity, unitPrice, isGift, rawUnitPrice: isGift ? '0,00' : rawUnit, prevUnitPrice };
      });
    }
    function readExchangeRows() {
      return Array.from(document.querySelectorAll('#exchange-items-list .item-row')).map((row) => {
        const name = row.querySelector('[data-field="name"]').value.trim();
        const quantity = Number(row.querySelector('[data-field="quantity"]').value);
        const rawUnit = row.querySelector('[data-field="unitPrice"]').value;
        const unitPrice = rawUnit.trim() === '' ? null : parsePrice(rawUnit);
        return { name, quantity, unitPrice, rawUnitPrice: rawUnit };
      });
    }
    function syncStateFromDom() {
      const form = document.getElementById('create-form');
      if (!form) return;
      const data = new FormData(form);
      formState.customerName = String(data.get('customerName') || '');
      formState.customerPhone = String(data.get('customerPhone') || '');
      formState.deliveryDate = String(data.get('deliveryDate') || '');
      formState.theme = String(data.get('theme') || '');
      formState.notes = String(data.get('notes') || '');
      formState.tagsText = String(data.get('tagsText') || '');
      formState.isExchange = Boolean(document.getElementById('is-exchange')?.checked);
      formState.exchangeNotes = String(data.get('exchangeNotes') || '');
      formState.paymentMethod = String(data.get('paymentMethod') || '');
      formState.paidAmount = String(data.get('paidAmount') || '');
      const itemRows = readItemRows();
      if (itemRows.length) {
        formState.items = itemRows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice, isGift: r.isGift, prevUnitPrice: r.prevUnitPrice }));
      }
      const exRows = readExchangeRows();
      if (exRows.length) {
        formState.exchangeItems = exRows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice }));
      }
    }
    function renderItems(items) {
      const list = document.getElementById('items-list');
      list.innerHTML = items.map((item, index) => {
        const isGift = Boolean(item.isGift);
        const displayPrice = isGift ? '0,00' : (typeof item.unitPrice === 'number' ? formatPrice(item.unitPrice) : escapeHtml(item.unitPrice || ''));
        const numericPrice = isGift ? 0 : (parsePrice(item.unitPrice) ?? 0);
        const qty = Number(item.quantity) || 1;
        return '<article class="item-row" data-is-gift="' + (isGift ? 'true' : 'false') + '" data-prev-price="' + escapeHtml(item.prevUnitPrice || '') + '">' +
          '<div class="item-head"><strong>Item ' + (index + 1) + (isGift ? ' <span class="gift-badge">🎁 Brinde</span>' : '') + '</strong>' +
          '<button class="ghost remove-item" type="button" aria-label="Remover item ' + (index + 1) + '">Remover</button></div>' +
          '<div class="item-fields">' +
            '<label>Produto<input data-field="name" maxlength="300" required value="' + escapeHtml(item.name) + '" placeholder="Ex.: 30 Caixas Milk"></label>' +
            '<label>Quantidade<input data-field="quantity" type="number" min="1" max="10000" step="1" required value="' + escapeHtml(qty) + '"></label>' +
            '<label>Preço unitário (R$)<input data-field="unitPrice" inputmode="decimal" autocomplete="off" ' + (isGift ? 'disabled ' : '') + 'value="' + displayPrice + '" placeholder="0,00"></label>' +
          '</div>' +
          '<div class="item-footer">' +
            '<label class="gift-toggle"><input type="checkbox" data-field="isGift" ' + (isGift ? 'checked' : '') + '><span>🎁 Brinde</span></label>' +
            '<div class="item-subtotal">' + (isGift ? '<span class="gift-badge">Sem valor monetário</span>' : 'Subtotal: <span data-subtotal>' + money(qty * numericPrice) + '</span>') + '</div>' +
          '</div></article>';
      }).join('');

      list.querySelectorAll('.remove-item').forEach((button) => {
        button.addEventListener('click', () => {
          const rows = readItemRows();
          const idx = Array.from(list.children).indexOf(button.closest('.item-row'));
          rows.splice(idx, 1);
          renderItems(rows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice, isGift: r.isGift, prevUnitPrice: r.prevUnitPrice })));
          updateSummary();
        });
      });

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
            priceInput.value = row.dataset.prevPrice && row.dataset.prevPrice !== '0,00' ? row.dataset.prevPrice : '';
            row.dataset.prevPrice = '';
          }
          const rows = readItemRows();
          renderItems(rows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice, isGift: r.isGift, prevUnitPrice: r.prevUnitPrice })));
          updateSummary();
        });
      });

      list.querySelectorAll('input:not([type="checkbox"])').forEach((input) => {
        input.addEventListener('input', updateSummary);
      });
      document.getElementById('items-count-badge').textContent = items.length + '/20 itens (máx. 20)';
      document.getElementById('add-item').disabled = items.length >= 20;
      updateSummary();
    }
    function renderExchangeItems(items) {
      const list = document.getElementById('exchange-items-list');
      list.innerHTML = items.map((item, index) => {
        const qty = Number(item.quantity) || 1;
        const val = parsePrice(item.unitPrice) ?? 0;
        return '<article class="item-row">' +
          '<div class="item-head"><strong>Item recebido ' + (index + 1) + '</strong>' +
          '<button class="ghost remove-exchange-item" type="button">Remover</button></div>' +
          '<div class="item-fields">' +
            '<label>Item recebido<input data-field="name" maxlength="200" value="' + escapeHtml(item.name) + '" placeholder="Ex.: Artes para redes sociais"></label>' +
            '<label>Quantidade<input data-field="quantity" type="number" min="1" max="10000" step="1" value="' + escapeHtml(qty) + '"></label>' +
            '<label>Valor est. (R$)<input data-field="unitPrice" inputmode="decimal" autocomplete="off" value="' + escapeHtml(typeof item.unitPrice === 'number' ? formatPrice(item.unitPrice) : (item.unitPrice || '')) + '" placeholder="0,00"></label>' +
          '</div>' +
          '<div class="item-footer"><span></span><div class="item-subtotal">Subtotal est.: <span data-ex-subtotal>' + money(qty * val) + '</span></div></div>' +
        '</article>';
      }).join('');

      list.querySelectorAll('.remove-exchange-item').forEach((button) => {
        button.addEventListener('click', () => {
          const rows = readExchangeRows();
          const idx = Array.from(list.children).indexOf(button.closest('.item-row'));
          rows.splice(idx, 1);
          renderExchangeItems(rows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice })));
          updateExchangeSummary();
        });
      });
      list.querySelectorAll('input').forEach((input) => input.addEventListener('input', updateExchangeSummary));
      document.getElementById('add-exchange-item').disabled = items.length >= 20;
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
    function updateSummary() {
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
      const total = totalCents / 100;
      const hasGiftItem = rows.some((r) => r.isGift);
      const hasChargedItem = rows.some((r) => !r.isGift && (r.unitPrice ?? 0) > 0);
      const giftOnlyBlocked = !isExchange && hasGiftItem && !hasChargedItem;

      document.getElementById('items-count').textContent = rows.length + (rows.length === 1 ? ' produto' : ' produtos');
      document.getElementById('items-quantity').textContent = quantity + (quantity === 1 ? ' unidade' : ' unidades');
      document.getElementById('items-total').textContent = isExchange ? 'R$ 0,00 (Permuta)' : money(total);

      const validationEl = document.getElementById('item-validation');
      if (rows.length > 20) validationEl.textContent = 'O pedido aceita no máximo 20 produtos.';
      else if (quantity > 100000) validationEl.textContent = 'A soma das quantidades não pode passar de 100.000.';
      else if (!Number.isSafeInteger(totalCents) || totalCents > 1000000000) validationEl.textContent = 'O total do pedido não pode ultrapassar R$ 10.000.000,00.';
      else if (giftOnlyBlocked) validationEl.textContent = 'Pedidos com brinde devem ter pelo menos um item cobrado.';
      else if (!valid) validationEl.textContent = 'Revise nome, quantidade e preço unitário de cada item.';
      else validationEl.textContent = '';

      updatePaymentDisplay(total);
      return {
        rows,
        total,
        quantity,
        giftOnlyBlocked,
        valid: valid && !giftOnlyBlocked && Number.isSafeInteger(totalCents) && totalCents <= 1000000000 && rows.length > 0 && rows.length <= 20 && quantity <= 100000,
      };
    }
    function updatePaymentDisplay(total) {
      const paidInput = document.getElementById('paid-amount');
      const remainingEl = document.getElementById('remaining-amount');
      const statusEl = document.getElementById('payment-status-badge');
      if (!paidInput || !remainingEl || !statusEl) return;
      const parsed = paidInput.value.trim() === '' ? 0 : parsePrice(paidInput.value);
      const clamped = parsed === null ? 0 : Math.min(total, Math.max(0, parsed));
      const remaining = Math.max(0, Math.round((total - clamped) * 100) / 100);
      remainingEl.textContent = money(remaining);
      if (total === 0) statusEl.textContent = 'Pago (R$ 0,00)';
      else if (clamped >= total) statusEl.textContent = 'Pago integralmente';
      else if (clamped > 0) statusEl.textContent = 'Sinal / Parcial';
      else statusEl.textContent = 'Pendente';
    }
    function toggleExchangeUI(isExchange) {
      const exSection = document.getElementById('exchange-section');
      const paySection = document.getElementById('payment-section');
      const paidInput = document.getElementById('paid-amount');
      const methodSelect = document.getElementById('payment-method');
      if (exSection) exSection.classList.toggle('hidden', !isExchange);
      if (paySection) paySection.classList.toggle('hidden', isExchange);
      if (isExchange) {
        if (paidInput) paidInput.value = '0,00';
        if (methodSelect) methodSelect.value = '';
      }
      updateSummary();
    }
    function renderForm() {
      pendingArgs = null;
      document.getElementById('title').textContent = 'Novo pedido';
      subtitle.textContent = 'Preencha os dados do cliente, itens e pagamento para revisar antes de criar.';
      app.innerHTML = '<form id="create-form">' +
        '<label>Nome do cliente *<input name="customerName" maxlength="200" required value="' + escapeHtml(formState.customerName) + '" placeholder="Ex.: Maria Silva"></label>' +
        '<label>Telefone / WhatsApp<input name="customerPhone" maxlength="50" value="' + escapeHtml(formState.customerPhone) + '" placeholder="(11) 99999-9999"></label>' +
        '<section class="wide section">' +
          '<div class="section-heading"><div><h3>Produtos *</h3><p id="items-count-badge">1/20 itens (máx. 20)</p></div><button class="add" id="add-item" type="button">＋ Adicionar item</button></div>' +
          '<div id="items-list"></div>' +
          '<div id="item-validation" role="alert" class="hint" style="margin-top:10px"></div>' +
          '<div class="summary"><span>Produtos</span><strong id="items-count"></strong><span>Quantidade total</span><strong id="items-quantity"></strong><span>Total do pedido</span><strong id="items-total" class="grand-total"></strong></div>' +
        '</section>' +
        '<div class="wide switch-row">' +
          '<div class="switch-copy"><strong>Permuta / Parceria</strong><small>Sem cobrança monetária (zera o pagamento)</small></div>' +
          '<label class="switch-control"><input id="is-exchange" type="checkbox" ' + (formState.isExchange ? 'checked' : '') + '><span class="switch-track"></span></label>' +
        '</div>' +
        '<section id="exchange-section" class="wide section section-exchange ' + (formState.isExchange ? '' : 'hidden') + '">' +
          '<div class="section-heading"><div><h3>O que você recebe em troca</h3><p>Informe os itens ou serviços recebidos na permuta.</p></div><button class="add" id="add-exchange-item" type="button">＋ Adicionar item</button></div>' +
          '<div id="exchange-items-list"></div>' +
          '<div class="summary"><span>Valor estimado da permuta</span><strong id="exchange-estimated-total"></strong></div>' +
          '<label style="margin-top:12px">Observações da permuta<textarea name="exchangeNotes" maxlength="1000" placeholder="Ex.: artes para redes sociais em troca de impressões...">' + escapeHtml(formState.exchangeNotes) + '</textarea></label>' +
        '</section>' +
        '<label>Prazo de entrega *<input name="deliveryDate" type="date" required value="' + escapeHtml(formState.deliveryDate) + '"></label>' +
        '<label>Tema<input name="theme" maxlength="200" value="' + escapeHtml(formState.theme) + '" placeholder="Ex.: Safari Baby"></label>' +
        '<section id="payment-section" class="wide section ' + (formState.isExchange ? 'hidden' : '') + '">' +
          '<h3>Pagamento / Sinal</h3>' +
          '<p style="margin:3px 0 0;font-size:12px">Opcional: informe apenas se já recebeu algum valor inicial.</p>' +
          '<div class="payment-grid">' +
            '<label>Forma de pagamento<select id="payment-method" name="paymentMethod">' +
              '<option value="">Selecione...</option>' +
              '<option value="pix"' + (formState.paymentMethod === 'pix' ? ' selected' : '') + '>PIX</option>' +
              '<option value="dinheiro"' + (formState.paymentMethod === 'dinheiro' ? ' selected' : '') + '>Dinheiro</option>' +
              '<option value="cartao_credito"' + (formState.paymentMethod === 'cartao_credito' ? ' selected' : '') + '>Cartão de Crédito</option>' +
              '<option value="cartao_debito"' + (formState.paymentMethod === 'cartao_debito' ? ' selected' : '') + '>Cartão de Débito</option>' +
              '<option value="transferencia"' + (formState.paymentMethod === 'transferencia' ? ' selected' : '') + '>Transferência</option>' +
              '<option value="outro"' + (formState.paymentMethod === 'outro' ? ' selected' : '') + '>Outro</option>' +
            '</select></label>' +
            '<label>Valor pago / Sinal (R$)<input id="paid-amount" name="paidAmount" inputmode="decimal" autocomplete="off" value="' + escapeHtml(formState.paidAmount) + '" placeholder="0,00"></label>' +
          '</div>' +
          '<div class="summary"><span>Status do pagamento</span><strong id="payment-status-badge">Pendente</strong><span>Saldo restante</span><strong id="remaining-amount">R$ 0,00</strong></div>' +
        '</section>' +
        '<label class="wide">Tags (separadas por vírgula)<input name="tagsText" maxlength="400" value="' + escapeHtml(formState.tagsText) + '" placeholder="Ex.: VIP, Urgente, Lembrancinha"></label>' +
        '<label class="wide">Observações<textarea name="notes" maxlength="2000" placeholder="Detalhes de personalização, acabamentos, laços...">' + escapeHtml(formState.notes) + '</textarea></label>' +
        '<div id="message" role="alert"></div>' +
        '<div class="actions"><button id="preview-button" type="submit">Revisar pedido</button></div>' +
      '</form>';

      renderItems(formState.items);
      renderExchangeItems(formState.exchangeItems);

      document.getElementById('add-item').onclick = () => {
        const rows = readItemRows();
        if (rows.length >= 20) return showError(new Error('O pedido aceita no máximo 20 produtos.'));
        rows.push({ name: '', quantity: 1, unitPrice: 0, isGift: false, rawUnitPrice: '' });
        renderItems(rows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice, isGift: r.isGift })));
        document.querySelector('#items-list .item-row:last-child [data-field="name"]').focus();
      };
      document.getElementById('add-exchange-item').onclick = () => {
        const rows = readExchangeRows();
        if (rows.length >= 20) return showError(new Error('A permuta aceita no máximo 20 itens.'));
        rows.push({ name: '', quantity: 1, unitPrice: null, rawUnitPrice: '' });
        renderExchangeItems(rows.map((r) => ({ name: r.name, quantity: r.quantity || 1, unitPrice: r.rawUnitPrice })));
        document.querySelector('#exchange-items-list .item-row:last-child [data-field="name"]').focus();
      };
      document.getElementById('is-exchange').addEventListener('change', (e) => {
        toggleExchangeUI(e.target.checked);
      });

      const paidInput = document.getElementById('paid-amount');
      paidInput.addEventListener('input', () => {
        paidInput.value = paidInput.value.replace(/[^0-9.,]/g, '');
        const summary = updateSummary();
        const parsed = paidInput.value.trim() === '' ? null : parsePrice(paidInput.value);
        if (parsed !== null && parsed > summary.total) {
          paidInput.value = formatPrice(summary.total);
        }
        updatePaymentDisplay(summary.total);
      });
      paidInput.addEventListener('blur', () => {
        const summary = updateSummary();
        const parsed = paidInput.value.trim() === '' ? null : parsePrice(paidInput.value);
        if (parsed !== null) {
          const clamped = Math.min(summary.total, Math.max(0, parsed));
          paidInput.value = formatPrice(clamped);
        }
        updatePaymentDisplay(summary.total);
      });

      document.getElementById('create-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        clearError();
        syncStateFromDom();

        const itemSummary = updateSummary();
        if (!itemSummary.valid) {
          return showError(new Error(itemSummary.giftOnlyBlocked
            ? 'Pedidos com brinde devem ter pelo menos um item cobrado.'
            : 'Revise os itens do pedido antes de continuar.'));
        }
        if (!formState.customerName.trim()) return showError(new Error('Informe o nome do cliente.'));
        if (!formState.deliveryDate) return showError(new Error('Informe a data de entrega.'));

        const isExchange = formState.isExchange;
        let paidAmount = 0;
        if (!isExchange && formState.paidAmount.trim() !== '') {
          const parsedPaid = parsePrice(formState.paidAmount);
          if (parsedPaid === null || parsedPaid < 0 || parsedPaid > itemSummary.total) {
            return showError(new Error('O valor pago deve estar entre R$ 0,00 e ' + money(itemSummary.total) + '.'));
          }
          paidAmount = Math.round(parsedPaid * 100) / 100;
        }

        const exchangeRows = isExchange ? readExchangeRows().filter((r) => r.name.length > 0) : [];
        if (isExchange) {
          const invalidEx = readExchangeRows().some((r) => (r.name || r.rawUnitPrice.trim()) && (!r.name || !Number.isSafeInteger(r.quantity) || r.quantity < 1 || r.quantity > 10000 || (r.rawUnitPrice.trim() && r.unitPrice === null)));
          if (invalidEx || exchangeRows.length > 20) {
            return showError(new Error('Confira os itens recebidos na permuta: nome, quantidade inteira e valor válido.'));
          }
        }

        const rawProductSummary = itemSummary.rows.map((p) => {
          const giftSuffix = p.isGift ? ' (Brinde)' : '';
          const qtySuffix = p.quantity > 1 ? ' (' + p.quantity + 'x)' : '';
          return p.name + giftSuffix + qtySuffix;
        }).join(', ');
        const productName = rawProductSummary.length > 300
          ? rawProductSummary.slice(0, 297).trimEnd() + '...'
          : rawProductSummary;

        const tags = formState.tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 20);

        const args = {
          customerName: formState.customerName.trim(),
          ...(formState.customerPhone.trim() ? { customerPhone: formState.customerPhone.trim() } : {}),
          productName,
          quantity: itemSummary.quantity,
          totalPrice: isExchange ? 0 : itemSummary.total,
          items: itemSummary.rows.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            unitPrice: item.isGift ? 0 : item.unitPrice,
            ...(item.isGift ? { isGift: true } : {}),
          })),
          deliveryDate: formState.deliveryDate,
          ...(formState.theme.trim() ? { theme: formState.theme.trim() } : {}),
          ...(formState.notes.trim() ? { notes: formState.notes.trim() } : {}),
          ...(tags.length ? { tags } : {}),
          ...(isExchange ? {
            isExchange: true,
            ...(exchangeRows.length ? {
              exchangeItems: exchangeRows.map((ex) => ({
                name: ex.name,
                quantity: ex.quantity,
                ...(ex.unitPrice !== null ? { value: ex.unitPrice } : {}),
                status: 'promised',
              })),
            } : {}),
            ...(formState.exchangeNotes.trim() ? { exchangeNotes: formState.exchangeNotes.trim() } : {}),
          } : {}),
          ...(!isExchange && paidAmount > 0 ? {
            paidAmount,
            ...(formState.paymentMethod ? { paymentMethod: formState.paymentMethod } : {}),
          } : {}),
          idempotencyKey: 'mcp-order-create-' + crypto.randomUUID(),
          confirmed: false,
        };

        busy = true;
        const btn = document.getElementById('preview-button');
        btn.disabled = true;
        try {
          const response = await callTool('create_order', args);
          const result = resultData(response);
          pendingArgs = args;
          renderPreview(result.preview || args, result);
        } catch (error) {
          showError(error);
          btn.disabled = false;
        } finally {
          busy = false;
        }
      });
    }
    function renderPreview(preview, serverResult) {
      const args = pendingArgs || preview || {};
      const items = Array.isArray(args.items) ? args.items : [];
      const isExchange = Boolean(args.isExchange);
      const exchangeItems = isExchange
        ? (Array.isArray(args.exchangeItems) ? args.exchangeItems : (Array.isArray(preview?.exchangeItems) ? preview.exchangeItems : []))
        : [];
      const exchangeNotes = isExchange ? String(args.exchangeNotes || preview?.exchangeNotes || '').trim() : '';
      const exchangeHtml = isExchange
        ? ('<h4 style="margin:12px 0 6px">Itens recebidos na permuta</h4><div class="preview-list">' +
          (exchangeItems.length > 0
            ? exchangeItems.map((ex) => {
                const qty = Number(ex.quantity) || 1;
                const val = ex.value ?? ex.unitPrice;
                const hasVal = val !== undefined && val !== null && val !== '';
                return '<article class="preview-item"><strong>' + escapeHtml(ex.name || 'Item') + '</strong><span>' + (hasVal ? money(qty * Number(val)) : 'Sem valor est.') + '</span><small>' + escapeHtml(qty) + ' un.' + (hasVal ? ' × ' + money(val) : '') + '</small></article>';
              }).join('')
            : '<div class="preview-item"><strong>Itens recebidos na permuta</strong><span>Nenhum</span></div>') +
          '</div>')
        : '';
      const total = isExchange ? 0 : Number(args.totalPrice ?? preview?.totalPrice ?? 0);
      const paid = isExchange ? 0 : Number(args.paidAmount ?? preview?.paidAmount ?? 0);
      const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);

      app.innerHTML = '<section id="preview"><h3>Confira antes de criar</h3>' +
        '<p>Cliente: <strong>' + escapeHtml(args.customerName || preview?.customerName) + '</strong>' + (args.customerPhone ? ' — ' + escapeHtml(args.customerPhone) : '') + '</p>' +
        (serverResult?.financialWarning ? '<div class="hint" style="margin-bottom:12px">' + escapeHtml(serverResult.financialWarning) + '</div>' : '') +
        '<div class="preview-list">' +
          items.map((item) => '<article class="preview-item"><strong>' + escapeHtml(item.name) + (item.isGift ? ' <span class="gift-badge">🎁 Brinde</span>' : '') + '</strong><span>' + (item.isGift ? 'R$ 0,00' : money(item.quantity * item.unitPrice)) + '</span><small>' + escapeHtml(item.quantity) + ' un. × ' + money(item.isGift ? 0 : item.unitPrice) + '</small></article>').join('') +
        '</div>' +
        exchangeHtml +
        '<div class="summary">' +
          '<span>Entrega</span><strong>' + escapeHtml(args.deliveryDate || '—') + '</strong>' +
          (args.theme ? '<span>Tema</span><strong>' + escapeHtml(args.theme) + '</strong>' : '') +
          (isExchange ? '<span>Modalidade</span><strong>Permuta / Parceria</strong>' : '') +
          (isExchange && exchangeNotes ? '<span>Observações da permuta</span><strong>' + escapeHtml(exchangeNotes) + '</strong>' : '') +
          '<span>Total</span><strong class="grand-total">' + (isExchange ? 'R$ 0,00 (Permuta)' : money(total)) + '</strong>' +
          (!isExchange ? '<span>Sinal / Pago</span><strong>' + money(paid) + '</strong><span>Saldo restante</span><strong>' + money(remaining) + '</strong>' : '') +
        '</div>' +
        '<div class="actions" style="margin-top:16px">' +
          '<button id="back" class="secondary" type="button">Voltar e ajustar</button>' +
          '<button id="confirm" type="button">Confirmar e criar pedido</button>' +
        '</div><div id="message" role="alert" style="margin-top:10px"></div></section>';

      document.getElementById('back').onclick = () => renderForm();
      document.getElementById('confirm').onclick = async () => {
        if (!pendingArgs || busy) return;
        busy = true;
        const btn = document.getElementById('confirm');
        btn.disabled = true;
        try {
          const response = await callTool('create_order', { ...pendingArgs, confirmed: true });
          const result = resultData(response);
          if (!result.success) throw new Error(result.message || 'Não foi possível criar o pedido.');
          app.innerHTML = '<section id="preview"><h3>✅ Pedido criado</h3><p>Pedido <strong>' + escapeHtml(result.orderNumber || '') + '</strong> registrado com sucesso.</p><div class="actions"><button id="new-another" class="secondary" type="button">Criar outro pedido</button></div></section>';
          subtitle.textContent = 'O pedido foi salvo no Luisices.';
          document.getElementById('new-another').onclick = () => {
            formState = {
              customerName: '', customerPhone: '', deliveryDate: '', theme: '', notes: '', tagsText: '',
              isExchange: false, exchangeNotes: '', paymentMethod: '', paidAmount: '',
              items: [{ name: '', quantity: 1, unitPrice: '', isGift: false }],
              exchangeItems: [{ name: '', quantity: 1, unitPrice: '' }],
            };
            renderForm();
          };
        } catch (error) {
          showError(error);
          btn.disabled = false;
        } finally {
          busy = false;
        }
      };
    }
    function applyPrefill(output) {
      const data = output?.structuredContent || output || {};
      const src = data.prefill || data.draft || data.order || data;
      if (src.customerName) formState.customerName = String(src.customerName);
      if (src.customerPhone) formState.customerPhone = String(src.customerPhone);
      if (src.deliveryDate) formState.deliveryDate = String(src.deliveryDate).slice(0, 10);
      if (src.theme) formState.theme = String(src.theme);
      if (src.notes) formState.notes = String(src.notes);
      if (typeof src.isExchange === 'boolean') formState.isExchange = src.isExchange;
      if (src.exchangeNotes) formState.exchangeNotes = String(src.exchangeNotes);
      if (src.paymentMethod) formState.paymentMethod = String(src.paymentMethod);
      if (src.paidAmount !== undefined && src.paidAmount !== null) formState.paidAmount = formatPrice(src.paidAmount);
      if (Array.isArray(src.tags) && src.tags.length) {
        formState.tagsText = src.tags.map((t) => typeof t === 'string' ? t : t?.name).filter(Boolean).join(', ');
      }
      if (Array.isArray(src.items) && src.items.length) {
        formState.items = src.items.slice(0, 20).map((it) => ({
          name: String(it.name || ''),
          quantity: Number(it.quantity) || 1,
          unitPrice: it.isGift ? '0,00' : formatPrice(it.unitPrice ?? 0),
          isGift: Boolean(it.isGift),
        }));
      } else if (src.productName) {
        formState.items = [{
          name: String(src.productName),
          quantity: Number(src.quantity) || 1,
          unitPrice: src.unitPrice !== undefined ? formatPrice(src.unitPrice) : (src.totalPrice !== undefined ? formatPrice(Number(src.totalPrice) / (Number(src.quantity) || 1)) : ''),
          isGift: false,
        }];
      } else if (src.productCategory && (!formState.items.length || !String(formState.items[0]?.name || '').trim())) {
        formState.items = [{
          name: String(src.productCategory),
          quantity: 1,
          unitPrice: '',
          isGift: false,
        }, ...formState.items.slice(1)];
      }
      renderForm();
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
        applyPrefill(message.params || {});
      }
    });

    renderForm();

    rpc('ui/initialize', {
      appInfo: { name: 'luisices-order-create', version: '6.0.0' },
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

function getOrderCreateWidgetHtml() {
  return ORDER_CREATE_WIDGET_HTML;
}

module.exports = {
  ORDER_CREATE_WIDGET_URI,
  ORDER_CREATE_WIDGET_HTML,
  getOrderCreateWidgetHtml,
};
