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
});
