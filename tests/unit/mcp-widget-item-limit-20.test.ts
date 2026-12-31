import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { ORDER_CREATE_WIDGET_HTML } = require('../../functions/mcp/orderCreateWidget.js');
const { ORDER_EDIT_WIDGET_HTML } = require('../../functions/mcp/orderEditWidget.js');
const { QUOTE_WIDGET_HTML } = require('../../functions/mcp/quoteWidget.js');

function loadWidget(html: string) {
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://localhost/' });
  return dom;
}

function sendToolResult(dom: JSDOM, params: unknown) {
  const { window } = dom;
  const event = new window.MessageEvent('message', {
    data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params },
  });
  Object.defineProperty(event, 'source', { value: window });
  window.dispatchEvent(event);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

const makeItems = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `Produto ${i + 1}`, quantity: 1, unitPrice: 10 }));

function fillExchangeRows(document: Document) {
  document.querySelectorAll('#exchange-items-list .item-row').forEach((row, i) => {
    (row.querySelector('[data-field="name"]') as HTMLInputElement).value = `Troca ${i + 1}`;
    (row.querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
    (row.querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '10,00';
  });
}

async function loadEditWithExchange() {
  const dom = loadWidget(ORDER_EDIT_WIDGET_HTML);
  const { document } = dom.window;
  await tick();
  sendToolResult(dom, {
    structuredContent: {
      order: {
        orderNumber: '#2026-0001', customerName: 'Cliente', customerPhone: '', deliveryDate: '2027-01-10',
        theme: '', notes: '', status: 'pending', version: 1, isExchange: true,
        exchangeItems: [{ name: 'Troca 1', quantity: 1, value: 10 }], exchangeNotes: '',
        totalPrice: 10, quantity: 1, items: makeItems(1),
      },
    },
  });
  await tick();
  const addEx = document.getElementById('add-exchange-item') as HTMLButtonElement;
  for (let i = 0; i < 19; i++) addEx.click();
  return dom;
}

async function loadCreateWithExchange() {
  const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
  const { document } = dom.window;
  await tick();
  const toggle = document.getElementById('is-exchange') as HTMLInputElement;
  toggle.checked = true;
  toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const addEx = document.getElementById('add-exchange-item') as HTMLButtonElement;
  for (let i = 0; i < 19; i++) addEx.click();
  document.querySelectorAll('#items-list .item-row').forEach((row, i) => {
    (row.querySelector('[data-field="name"]') as HTMLInputElement).value = `Produto ${i + 1}`;
    (row.querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
    (row.querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '10,00';
  });
  (document.querySelector('[name="customerName"]') as HTMLInputElement).value = 'Cliente Teste';
  (document.querySelector('[name="deliveryDate"]') as HTMLInputElement).value = '2027-01-10';
  return dom;
}

describe('widgets MCP — teto de 20 itens (etapa 3, Alternativa B)', () => {
  it('não mantém nenhum teto 10 de itens/permuta nos três widgets', () => {
    for (const html of [ORDER_CREATE_WIDGET_HTML, ORDER_EDIT_WIDGET_HTML, QUOTE_WIDGET_HTML]) {
      expect(html).not.toContain('máximo 10 produtos');
      expect(html).not.toContain('máximo 10 itens');
      expect(html).not.toContain('até 10 itens');
      expect(html).not.toContain('de 1 a 10 itens');
      expect(html).not.toContain('/10 itens');
    }
    expect(ORDER_CREATE_WIDGET_HTML).toContain("'/20 itens (máx. 20)'");
    expect(ORDER_CREATE_WIDGET_HTML).toContain('src.items.slice(0, 20)');
    expect(QUOTE_WIDGET_HTML).toContain('list.children.length>=20');
    expect(QUOTE_WIDGET_HTML).toContain('items.length>20');
  });

  it('create: monta 20 linhas, desabilita o botão na 20ª e o badge mostra /20', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    expect(document.getElementById('items-count-badge')?.textContent).toBe('1/20 itens (máx. 20)');
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) add.click();
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(20);
    expect(document.getElementById('items-count-badge')?.textContent).toBe('20/20 itens (máx. 20)');
    expect((document.getElementById('add-item') as HTMLButtonElement).disabled).toBe(true);
    dom.window.close();
  });

  it('create: 20 itens válidos passam na validação', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) add.click();
    document.querySelectorAll('#items-list .item-row').forEach((row, i) => {
      (row.querySelector('[data-field="name"]') as HTMLInputElement).value = `Produto ${i + 1}`;
      (row.querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
      (row.querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '10,00';
    });
    (document.querySelector('[name="customerName"]') as HTMLInputElement).value = 'Cliente Teste';
    (document.querySelector('[name="deliveryDate"]') as HTMLInputElement).value = '2027-01-10';
    const form = document.getElementById('create-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('item-validation')?.textContent).toBe('');
    expect(document.getElementById('message')?.textContent || '').not.toContain('máximo 20');
    dom.window.close();
  });

  it('create: 21 linhas são barradas no submit com a mensagem nova', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) add.click();
    document.querySelectorAll('#items-list .item-row').forEach((row, i) => {
      (row.querySelector('[data-field="name"]') as HTMLInputElement).value = `Produto ${i + 1}`;
      (row.querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
      (row.querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '10,00';
    });
    // 21ª linha injetada no DOM (pela UI o botão já está desabilitado em 20).
    const list = document.getElementById('items-list') as HTMLElement;
    list.appendChild(list.children[0].cloneNode(true));
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(21);
    const form = document.getElementById('create-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('item-validation')?.textContent).toBe('O pedido aceita no máximo 20 produtos.');
    dom.window.close();
  });

  it('create: prefill com 15 itens carrega as 15 linhas (não trunca em 10)', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, { structuredContent: { prefill: { customerName: 'Cliente', items: makeItems(15) } } });
    await tick();
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(15);
    expect(document.getElementById('items-count-badge')?.textContent).toBe('15/20 itens (máx. 20)');
    dom.window.close();
  });

  it('create: permuta monta 20 linhas e desabilita o botão de adicionar', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    const toggle = document.getElementById('is-exchange') as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const addEx = document.getElementById('add-exchange-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) addEx.click();
    expect(document.querySelectorAll('#exchange-items-list .item-row')).toHaveLength(20);
    expect((document.getElementById('add-exchange-item') as HTMLButtonElement).disabled).toBe(true);
    dom.window.close();
  });

  it('edit: pedido com 15 itens carrega 15 linhas; adicionar para em 20 com a mensagem nova', async () => {
    const dom = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, {
      structuredContent: {
        order: {
          orderNumber: '#2026-0001', customerName: 'Cliente', customerPhone: '', deliveryDate: '2027-01-10',
          theme: '', notes: '', status: 'pending', version: 1, isExchange: false, exchangeItems: [],
          totalPrice: 150, quantity: 15, items: makeItems(15),
        },
      },
    });
    await tick();
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(15);
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 5; i++) add.click();
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(20);
    add.click();
    expect(document.querySelectorAll('#items-list .item-row')).toHaveLength(20);
    expect(document.getElementById('message')?.textContent || '').toContain('O pedido aceita no máximo 20 produtos.');

    // 21 linhas: validação do resumo barra com a mensagem nova.
    const list = document.getElementById('items-list') as HTMLElement;
    list.appendChild(list.children[0].cloneNode(true));
    const form = document.getElementById('edit-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('item-validation')?.textContent).toBe('O pedido aceita no máximo 20 produtos.');
    dom.window.close();
  });

  it('quote: monta 20 itens, a 21ª é barrada e o submit valida 20 (não 21)', async () => {
    const dom = loadWidget(QUOTE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, { structuredContent: { mode: 'create', quote: {} } });
    await tick();
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) add.click();
    expect(document.querySelectorAll('[data-item]')).toHaveLength(20);
    add.click();
    expect(document.querySelectorAll('[data-item]')).toHaveLength(20);
    expect(document.getElementById('message')?.textContent || '').toContain('O orçamento aceita até 20 itens.');

    document.querySelectorAll('[data-item]').forEach((row, i) => {
      (row.querySelector('[data-name]') as HTMLInputElement).value = `Produto ${i + 1}`;
      (row.querySelector('[data-qty]') as HTMLInputElement).value = '1';
      (row.querySelector('[data-price]') as HTMLInputElement).value = '10';
    });
    (document.querySelector('[name="customerName"]') as HTMLInputElement).value = 'Cliente Teste';
    const form = document.getElementById('quote-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent || '').not.toContain('de 1 a 20 itens');
    dom.window.close();
  });

  it('quote: submit com 21 itens é barrado com a mensagem nova', async () => {
    const dom = loadWidget(QUOTE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, { structuredContent: { mode: 'create', quote: {} } });
    await tick();
    const add = document.getElementById('add-item') as HTMLButtonElement;
    for (let i = 0; i < 19; i++) add.click();
    document.querySelectorAll('[data-item]').forEach((row, i) => {
      (row.querySelector('[data-name]') as HTMLInputElement).value = `Produto ${i + 1}`;
      (row.querySelector('[data-qty]') as HTMLInputElement).value = '1';
      (row.querySelector('[data-price]') as HTMLInputElement).value = '10';
    });
    const list = document.getElementById('items') as HTMLElement;
    list.appendChild(list.children[0].cloneNode(true));
    expect(document.querySelectorAll('[data-item]')).toHaveLength(21);
    (document.querySelector('[name="customerName"]') as HTMLInputElement).value = 'Cliente Teste';
    const form = document.getElementById('quote-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent || '').toContain('de 1 a 20 itens');
    dom.window.close();
  });

  it('create: prefill com 20 itens carrega 20 linhas íntegras', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, { structuredContent: { prefill: { customerName: 'Cliente', items: makeItems(20) } } });
    await tick();
    const rows = document.querySelectorAll('#items-list .item-row');
    expect(rows).toHaveLength(20);
    expect((rows[0].querySelector('[data-field="name"]') as HTMLInputElement).value).toBe('Produto 1');
    expect((rows[19].querySelector('[data-field="name"]') as HTMLInputElement).value).toBe('Produto 20');
    expect((rows[19].querySelector('[data-field="quantity"]') as HTMLInputElement).value).toBe('1');
    expect((rows[19].querySelector('[data-field="unitPrice"]') as HTMLInputElement).value).toBe('10,00');
    expect(document.getElementById('items-count-badge')?.textContent).toBe('20/20 itens (máx. 20)');
    dom.window.close();
  });

  it('create: prefill com 25 itens trunca para 20', async () => {
    const dom = loadWidget(ORDER_CREATE_WIDGET_HTML);
    const { document } = dom.window;
    await tick();
    sendToolResult(dom, { structuredContent: { prefill: { customerName: 'Cliente', items: makeItems(25) } } });
    await tick();
    const rows = document.querySelectorAll('#items-list .item-row');
    expect(rows).toHaveLength(20);
    expect((rows[19].querySelector('[data-field="name"]') as HTMLInputElement).value).toBe('Produto 20');
    expect(document.getElementById('items-count-badge')?.textContent).toBe('20/20 itens (máx. 20)');
    dom.window.close();
  });

  it('create: permuta — submit com 20 itens válidos não mostra o erro da permuta', async () => {
    const dom = await loadCreateWithExchange();
    const { document } = dom.window;
    expect(document.querySelectorAll('#exchange-items-list .item-row')).toHaveLength(20);
    fillExchangeRows(document);
    const form = document.getElementById('create-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent || '').not.toContain('Confira os itens recebidos na permuta');
    dom.window.close();
  });

  it('create: permuta — submit com 21 itens é barrado na validação', async () => {
    const dom = await loadCreateWithExchange();
    const { document } = dom.window;
    fillExchangeRows(document);
    // 21ª linha injetada no DOM (pela UI o botão já está desabilitado em 20).
    const list = document.getElementById('exchange-items-list') as HTMLElement;
    list.appendChild(list.children[0].cloneNode(true));
    expect(document.querySelectorAll('#exchange-items-list .item-row')).toHaveLength(21);
    fillExchangeRows(document);
    const form = document.getElementById('create-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent).toBe('Confira os itens recebidos na permuta: nome, quantidade inteira e valor válido.');
    dom.window.close();
  });

  it('edit: permuta monta 20 itens, desabilita o botão de adicionar e o submit com 20 válidos passa', async () => {
    const dom = await loadEditWithExchange();
    const { document } = dom.window;
    expect(document.querySelectorAll('#exchange-items-list .item-row')).toHaveLength(20);
    expect((document.getElementById('add-exchange-item') as HTMLButtonElement).disabled).toBe(true);
    fillExchangeRows(document);
    const form = document.getElementById('edit-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent || '').not.toContain('Confira os itens recebidos na permuta.');
    dom.window.close();
  });

  it('edit: permuta — submit com 21 itens é barrado com "Confira os itens recebidos na permuta."', async () => {
    const dom = await loadEditWithExchange();
    const { document } = dom.window;
    fillExchangeRows(document);
    // 21ª linha injetada no DOM (pela UI o botão já está desabilitado em 20).
    const list = document.getElementById('exchange-items-list') as HTMLElement;
    list.appendChild(list.children[0].cloneNode(true));
    expect(document.querySelectorAll('#exchange-items-list .item-row')).toHaveLength(21);
    fillExchangeRows(document);
    const form = document.getElementById('edit-form') as HTMLFormElement;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    expect(document.getElementById('message')?.textContent).toBe('Confira os itens recebidos na permuta.');
    dom.window.close();
  });

  it('correção 3 (prova comportamental): edit mantém status/receivedAt no ciclo render → add → read → submit', async () => {
    const dom = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const { window } = dom;
    const { document } = window;
    const postedCalls: any[] = [];
    const origPost = window.postMessage.bind(window);
    window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedCalls.push(msg);
      return origPost(msg, targetOrigin as any);
    }) as any;

    await tick();
    sendToolResult(dom, {
      structuredContent: {
        order: {
          orderNumber: '#2026-0099',
          customerName: 'Parceira Teste',
          customerPhone: '11999999999',
          deliveryDate: '2027-02-10',
          theme: '',
          notes: '',
          status: 'pending',
          version: 1,
          isExchange: true,
          exchangeItems: [
            { name: 'Reels prometido', quantity: 1, value: 100, status: 'promised' },
            { name: 'Papel recebido', quantity: 1, value: 80, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
            { name: 'dinheiro', quantity: 1, value: 300 },
          ],
          exchangeNotes: '',
          totalPrice: 0,
          quantity: 1,
          items: makeItems(1),
        },
      },
    });
    await tick();

    // Clica "+ Adicionar item" para provar que re-render não apaga status/receivedAt das linhas existentes
    (document.getElementById('add-exchange-item') as HTMLButtonElement).click();
    const rowsAfterAdd = (window as any).readExchangeRows();
    expect(rowsAfterAdd[0]).toMatchObject({ name: 'Reels prometido', status: 'promised' });
    expect(rowsAfterAdd[0].receivedAt).toBeUndefined();
    expect(rowsAfterAdd[1]).toMatchObject({
      name: 'Papel recebido',
      status: 'received',
      receivedAt: '2026-12-30T20:57:00.000Z',
    });
    expect(rowsAfterAdd[2]).toMatchObject({ name: 'dinheiro' });
    expect(rowsAfterAdd[2].status).toBeUndefined();
    expect(rowsAfterAdd[2].receivedAt).toBeUndefined();

    // Edita apenas a quantidade da linha promised e submete
    const firstRowQty = document.querySelector('#exchange-items-list .item-row [data-field="quantity"]') as HTMLInputElement;
    firstRowQty.value = '2';
    const form = document.getElementById('edit-form') as HTMLFormElement;
    form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const updateCall = postedCalls.find((m) => m.params?.name === 'update_order');
    expect(updateCall).toBeDefined();
    expect(updateCall.params.arguments.exchangeItems).toEqual([
      { existingIndex: 0, name: 'Reels prometido', quantity: 2, value: 100, status: 'promised' },
      { existingIndex: 1, name: 'Papel recebido', quantity: 1, value: 80, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
      { existingIndex: 2, name: 'dinheiro', quantity: 1, value: 300 },
    ]);
    dom.window.close();
  });

  it('correção 3: create envia exchangeItems com status promised explícito no submit', async () => {
    const dom = await loadCreateWithExchange();
    const { window } = dom;
    const { document } = window;
    const postedCalls: any[] = [];
    const origPost = window.postMessage.bind(window);
    window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedCalls.push(msg);
      return origPost(msg, targetOrigin as any);
    }) as any;

    (document.querySelector('[name="customerName"]') as HTMLInputElement).value = 'Parceira Nova';
    (document.querySelector('[name="deliveryDate"]') as HTMLInputElement).value = '2027-02-20';
    const prodName = document.querySelector('#items-list .item-row [data-field="name"]') as HTMLInputElement;
    const prodQty = document.querySelector('#items-list .item-row [data-field="quantity"]') as HTMLInputElement;
    const prodPrice = document.querySelector('#items-list .item-row [data-field="unitPrice"]') as HTMLInputElement;
    prodName.value = 'Kit Convite';
    prodQty.value = '1';
    prodPrice.value = '100,00';

    const exName = document.querySelector('#exchange-items-list .item-row [data-field="name"]') as HTMLInputElement;
    const exQty = document.querySelector('#exchange-items-list .item-row [data-field="quantity"]') as HTMLInputElement;
    const exPrice = document.querySelector('#exchange-items-list .item-row [data-field="unitPrice"]') as HTMLInputElement;
    exName.value = 'Divulgação Reels';
    exQty.value = '1';
    exPrice.value = '150,00';

    const form = document.getElementById('create-form') as HTMLFormElement;
    form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const createCall = postedCalls.find((m) => m.params?.name === 'create_order');
    expect(createCall).toBeDefined();
    expect(createCall.params.arguments.exchangeItems).toEqual([
      { name: 'Divulgação Reels', quantity: 1, value: 150, status: 'promised' },
    ]);
    dom.window.close();
  });

  it('correção 4 (P2 Codex): linhas novas no editor MCP nascem com status promised, preservando ausência só no legado existente', async () => {
    // Caso 1: pedido com 1 item legado sem status + clique em "Adicionar item"
    const domLegacy = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const postedLegacy: any[] = [];
    const origPostLegacy = domLegacy.window.postMessage.bind(domLegacy.window);
    domLegacy.window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedLegacy.push(msg);
      return origPostLegacy(msg, targetOrigin as any);
    }) as any;

    await tick();
    sendToolResult(domLegacy, {
      structuredContent: {
        order: {
          orderNumber: '#2026-0100',
          customerName: 'Parceira Legado',
          customerPhone: '11999999999',
          deliveryDate: '2027-02-15',
          theme: '',
          notes: '',
          status: 'pending',
          version: 1,
          isExchange: true,
          exchangeItems: [{ name: 'dinheiro', quantity: 1, value: 300 }],
          exchangeNotes: '',
          totalPrice: 0,
          quantity: 1,
          items: makeItems(1),
        },
      },
    });
    await tick();

    (domLegacy.window.document.getElementById('add-exchange-item') as HTMLButtonElement).click();
    const exchangeRows = domLegacy.window.document.querySelectorAll('#exchange-items-list .item-row');
    expect(exchangeRows).toHaveLength(2);
    (exchangeRows[1].querySelector('[data-field="name"]') as HTMLInputElement).value = 'Nova contrapartida';
    (exchangeRows[1].querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
    (exchangeRows[1].querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '50,00';

    (domLegacy.window.document.getElementById('edit-form') as HTMLFormElement)
      .dispatchEvent(new domLegacy.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const updateLegacy = postedLegacy.find((m) => m.params?.name === 'update_order');
    expect(updateLegacy).toBeDefined();
    expect(updateLegacy.params.arguments.exchangeItems).toEqual([
      { existingIndex: 0, name: 'dinheiro', quantity: 1, value: 300 },
      { name: 'Nova contrapartida', quantity: 1, value: 50, status: 'promised' },
    ]);
    expect(updateLegacy.params.arguments.exchangeItems[0]).not.toHaveProperty('status');
    domLegacy.window.close();

    // Caso 2: pedido sem nenhuma contrapartida — linha inicial nasce como promised
    const domEmpty = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const postedEmpty: any[] = [];
    const origPostEmpty = domEmpty.window.postMessage.bind(domEmpty.window);
    domEmpty.window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedEmpty.push(msg);
      return origPostEmpty(msg, targetOrigin as any);
    }) as any;

    await tick();
    sendToolResult(domEmpty, {
      structuredContent: {
        order: {
          orderNumber: '#2026-0101',
          customerName: 'Parceira Vazia',
          customerPhone: '11999999999',
          deliveryDate: '2027-02-16',
          theme: '',
          notes: '',
          status: 'pending',
          version: 1,
          isExchange: true,
          exchangeItems: [],
          exchangeNotes: '',
          totalPrice: 0,
          quantity: 1,
          items: makeItems(1),
        },
      },
    });
    await tick();

    const seedRow = domEmpty.window.document.querySelector('#exchange-items-list .item-row') as HTMLElement;
    (seedRow.querySelector('[data-field="name"]') as HTMLInputElement).value = 'Primeira contrapartida';
    (seedRow.querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
    (seedRow.querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '120,00';

    (domEmpty.window.document.getElementById('edit-form') as HTMLFormElement)
      .dispatchEvent(new domEmpty.window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const updateEmpty = postedEmpty.find((m) => m.params?.name === 'update_order');
    expect(updateEmpty).toBeDefined();
    expect(updateEmpty.params.arguments.exchangeItems).toEqual([
      { name: 'Primeira contrapartida', quantity: 1, value: 120, status: 'promised' },
    ]);
    domEmpty.window.close();
  });

  it('correção 5 (P2 Codex): status null ou inválido no editor MCP normaliza para promised; legado undefined e received ficam intactos', async () => {
    const dom = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const { window } = dom;
    const { document } = window;
    const postedCalls: any[] = [];
    const origPost = window.postMessage.bind(window);
    window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedCalls.push(msg);
      return origPost(msg, targetOrigin as any);
    }) as any;

    await tick();
    sendToolResult(dom, {
      structuredContent: {
        order: {
          orderNumber: '#2026-0102',
          customerName: 'Parceira Null',
          customerPhone: '11999999999',
          deliveryDate: '2027-02-17',
          theme: '',
          notes: '',
          status: 'pending',
          version: 1,
          isExchange: true,
          exchangeItems: [
            { name: 'Item null', quantity: 1, value: 70, status: null },
            { name: 'Item typo', quantity: 1, value: 80, status: 'recieved' },
            { name: 'Legado puro', quantity: 1, value: 300 },
            { name: 'Recebido com data', quantity: 1, value: 90, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
          ],
          exchangeNotes: '',
          totalPrice: 0,
          quantity: 1,
          items: makeItems(1),
        },
      },
    });
    await tick();

    // Edita apenas a quantidade do primeiro item (status: null) e submete
    const firstRowQty = document.querySelector('#exchange-items-list .item-row [data-field="quantity"]') as HTMLInputElement;
    firstRowQty.value = '2';
    (document.getElementById('edit-form') as HTMLFormElement)
      .dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const updateCall = postedCalls.find((m) => m.params?.name === 'update_order');
    expect(updateCall).toBeDefined();
    expect(updateCall.params.arguments.exchangeItems).toEqual([
      { existingIndex: 0, name: 'Item null', quantity: 2, value: 70, status: 'promised' },
      { existingIndex: 1, name: 'Item typo', quantity: 1, value: 80, status: 'promised' },
      { existingIndex: 2, name: 'Legado puro', quantity: 1, value: 300 },
      { existingIndex: 3, name: 'Recebido com data', quantity: 1, value: 90, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
    ]);
    expect(updateCall.params.arguments.exchangeItems[2]).not.toHaveProperty('status');
    dom.window.close();
  });

  it('correção 8 (regressão Correção 6 × widget): widget preserva existingIndex de ponta a ponta e executor mantém legado sem status e received intacto', async () => {
    const { AiToolsExecutor } = require('../../functions/ai/tools');
    const { executeScopedToolByName } = require('../../functions/mcp/endpoint');
    const { AiDataRepositories } = require('../../functions/ai/repositories');

    const RECEIVED_AT = '2026-12-30T20:57:00.000Z';
    const orderDoc = {
      orderNumber: '#2026-0108',
      userId: 'owner',
      customerName: 'Parceira Legado',
      customerPhone: '11999999999',
      productName: 'Produto 1',
      deliveryDate: '2027-02-18',
      theme: '',
      notes: '',
      status: 'pending',
      version: 1,
      isExchange: true,
      exchangeItems: [
        { name: 'Legado dinheiro', quantity: 1, value: 300 },
        { name: 'Recebido com data', quantity: 1, value: 90, status: 'received', receivedAt: RECEIVED_AT },
      ],
      exchangeNotes: '',
      price: 0,
      totalPrice: 0,
      quantity: 1,
      items: makeItems(1),
    };

    const records = new Map<string, Record<string, unknown>>([['orders/order-108', orderDoc]]);
    const snapshot = (id: string, coll = 'orders') => ({
      id, path: `${coll}/${id}`, exists: records.has(`${coll}/${id}`), data: () => records.get(`${coll}/${id}`),
    });
    const db = {
      collection: (name: string) => ({
        doc: (id: string) => ({ id, path: `${name}/${id}`, get: async () => snapshot(id, name) }),
        where: (_field: string, _op: string, value: string) => ({
          limit: () => ({
            get: async () => ({
              docs: [...records.entries()]
                .filter(([path, data]) => path.startsWith(`${name}/`) && data.orderNumber === value)
                .map(([path]) => snapshot(path.split('/').at(-1)!, name)),
            }),
          }),
        }),
      }),
      runTransaction: async (fn: any) => fn({
        get: async (ref: any) => snapshot(ref.id, ref.path.split('/')[0]),
        set: (ref: any, data: any) => records.set(ref.path, data),
        update: (ref: any, data: any) => records.set(ref.path, { ...(records.get(ref.path) || {}), ...data }),
      }),
    };
    const scope = {
      uid: 'owner', isAdmin: false, permissions: { orders: { edit: true } }, mcpScopes: ['orders:update'],
    };
    const executor = new AiToolsExecutor(new AiDataRepositories(db));

    // Carrega o formulário real do executor (que inclui existingIndex posicional)
    const editForm = await executeScopedToolByName(
      executor,
      'get_order_edit_form',
      { orderNumber: '#2026-0108' },
      scope,
      scope.mcpScopes,
    );

    const dom = loadWidget(ORDER_EDIT_WIDGET_HTML);
    const { window } = dom;
    const { document } = window;
    const postedCalls: any[] = [];
    const origPost = window.postMessage.bind(window);
    window.postMessage = ((msg: any, targetOrigin?: string) => {
      if (msg?.method === 'tools/call') postedCalls.push(msg);
      return origPost(msg, targetOrigin as any);
    }) as any;

    await tick();
    sendToolResult(dom, { structuredContent: editForm });
    await tick();

    // Muda quantidade da segunda linha (item recebido) e adiciona uma linha nova
    const rowsBeforeAdd = document.querySelectorAll('#exchange-items-list .item-row');
    (rowsBeforeAdd[1].querySelector('[data-field="quantity"]') as HTMLInputElement).value = '2';

    (document.getElementById('add-exchange-item') as HTMLButtonElement).click();
    const rowsAfterAdd = document.querySelectorAll('#exchange-items-list .item-row');
    expect(rowsAfterAdd).toHaveLength(3);
    (rowsAfterAdd[2].querySelector('[data-field="name"]') as HTMLInputElement).value = 'Nova contrapartida';
    (rowsAfterAdd[2].querySelector('[data-field="quantity"]') as HTMLInputElement).value = '1';
    (rowsAfterAdd[2].querySelector('[data-field="unitPrice"]') as HTMLInputElement).value = '45,00';

    (document.getElementById('edit-form') as HTMLFormElement)
      .dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const updateCall = postedCalls.find((m) => m.params?.name === 'update_order');
    expect(updateCall).toBeDefined();
    expect(updateCall.params.arguments.exchangeItems).toEqual([
      { existingIndex: 0, name: 'Legado dinheiro', quantity: 1, value: 300 },
      { existingIndex: 1, name: 'Recebido com data', quantity: 2, value: 90, status: 'received', receivedAt: RECEIVED_AT },
      { name: 'Nova contrapartida', quantity: 1, value: 45, status: 'promised' },
    ]);
    expect(updateCall.params.arguments.exchangeItems[0]).not.toHaveProperty('status');
    expect(updateCall.params.arguments.exchangeItems[2]).not.toHaveProperty('existingIndex');

    // Agora envia o payload EXATO do widget para o executor real
    const preview = await executeScopedToolByName(
      executor,
      'update_order',
      updateCall.params.arguments,
      scope,
      scope.mcpScopes,
    );
    expect(preview.status).toBe('preview');
    expect(preview.preview.changes.exchangeItems).toEqual([
      { name: 'Legado dinheiro', quantity: 1, value: 300 },
      { name: 'Recebido com data', quantity: 2, value: 90, status: 'received', receivedAt: RECEIVED_AT },
      { name: 'Nova contrapartida', quantity: 1, value: 45, status: 'promised' },
    ]);
    expect(preview.preview.changes.exchangeItems[0]).not.toHaveProperty('status');
    dom.window.close();
  });
});
