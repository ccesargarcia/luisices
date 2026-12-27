import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ORDER_NOTICE_DEFINITIONS,
  SavedOrderNoticeTemplate,
  findSavedOrderNoticeTemplateByName,
  getOrderNoticeEffectiveMessage,
  getOrderNoticePhoneWarning,
  getOrderNoticeSendError,
  getSavedOrderNoticeDuplicateNameError,
  interpolateOrderNoticeTemplate,
  isValidWhatsAppPhone,
  normalizeSavedOrderNoticeName,
  parseSavedOrderNoticeSelection,
  resolveEffectiveOrderNoticeImage,
  resolveOrderNoticeImage,
  resolveOrderNoticeSendMode,
  resolveOrderNoticeTemplate,
  resolveSavedOrderNoticeImage,
  savedOrderNoticeSelectionValue,
  savedOrderNoticeTemplateIdForName,
  shouldShowOrderWhatsAppNotices,
  shouldShowOrderWhatsAppNoticesFailClosed,
  sortSavedOrderNoticeTemplates,
  suggestOrderNoticeSelection,
  validateSavedOrderNoticeTemplateInput,
} from '../../src/app/utils/whatsappNotices';
import {
  loadAllConvertedCatalogOrderIds,
  FetchConvertedCatalogOrderIdsPage,
} from '../../src/app/utils/convertedCatalogOrderIds';
import {
  fetchWhatsAppImageFile,
  resolveOrderNoticeSendMessage,
  resolveShareFeedback,
  shareFileOrWhatsApp,
} from '../../src/app/utils/whatsappShare';

const baseOrder = {
  customerName: 'Mariana Silva',
  customerPhone: '11999998888',
  productName: 'Agenda Personalizada 2026',
  quantity: 1,
  price: 135,
  deliveryDate: '2026-12-20',
};

describe('Avisos de WhatsApp do pedido (whatsapp-order-notices)', () => {
  describe('gate por origem do pedido', () => {
    it('mostra os avisos para pedido criado manualmente pela equipe (sem source)', () => {
      expect(shouldShowOrderWhatsAppNotices({})).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: undefined })).toBe(true);
    });

    it('mostra os avisos para pedido manual com source web', () => {
      expect(shouldShowOrderWhatsAppNotices({ source: 'web' })).toBe(true);
    });

    it('NÃO mostra os avisos para pedido vindo da lojinha (source store)', () => {
      expect(shouldShowOrderWhatsAppNotices({ source: 'store' })).toBe(false);
    });

    // Células incorporadas dos testes adversariais do revisor independente:
    it("NÃO mostra para source 'STORE' (caixa alta) nem ' store ' (espaços) — normalização trim+lowercase", () => {
      expect(shouldShowOrderWhatsAppNotices({ source: 'STORE' })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ source: ' store ' })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ source: 'Store' })).toBe(false);
    });

    it('NÃO mostra para lojinha legada: catalogOrderId presente sem source gravado', () => {
      expect(shouldShowOrderWhatsAppNotices({ catalogOrderId: 'cat-123' })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ source: undefined, catalogOrderId: 'cat-123' })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ source: 'web', catalogOrderId: 'cat-123' })).toBe(false);
    });

    it("NÃO mostra para source 'store' mesmo sem catalogOrderId", () => {
      expect(shouldShowOrderWhatsAppNotices({ source: 'store', catalogOrderId: null })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ source: 'store', catalogOrderId: undefined })).toBe(false);
    });

    it('mostra para manual sem nenhum dos dois sinais (null/undefined/vazio mostram)', () => {
      expect(shouldShowOrderWhatsAppNotices({ source: null as any })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: '' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: '   ' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ catalogOrderId: null })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ catalogOrderId: '' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ catalogOrderId: '   ' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: null as any, catalogOrderId: null })).toBe(true);
    });

    it('mostra para demais origens da equipe (alexa, MCP, chatgpt)', () => {
      expect(shouldShowOrderWhatsAppNotices({ source: 'alexa' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: 'chatgpt-mcp' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: 'mcp-api-key' })).toBe(true);
    });

    // Rodada final (Rota 2 — gate enriquecido, somente leitura):
    // o legado da lojinha NÃO tem source NEM catalogOrderId; quem o
    // cobre é o marcador estruturado nas notes e o vínculo reverso.
    it('NÃO mostra para o legado na FORMA REAL: sem source, sem catalogOrderId, com marcador nas notes', () => {
      const legacyStoreOrder = {
        id: 'ord-legado-1',
        source: undefined,
        catalogOrderId: undefined,
        notes: '[Origem: Lojinha Online • Código LJ-0042]\n\n1. Agenda Personalizada (1x)\n   Prazo: 5 dias úteis',
      };
      expect(shouldShowOrderWhatsAppNotices(legacyStoreOrder)).toBe(false);
      // idem com os campos simplesmente ausentes do documento
      expect(shouldShowOrderWhatsAppNotices({ notes: legacyStoreOrder.notes })).toBe(false);
    });

    it('NÃO mostra para o marcador dos DOIS escritores (formatos reais)', () => {
      // src/services/firebaseCatalogOrderService.ts:325 (conversão no painel)
      const painelNotes = '[Origem: Lojinha Online • Código LJ-0007]\n\n1. Caneca (2x)';
      // functions/ai/catalogTools.js:435 (conversão MCP/AI) — mesmo prefixo, como 1ª linha das notes
      const mcpNotes = '[Origem: Lojinha Online • Código cat-abc123]\nObservações do cliente: sem cebola\n1. Caneca (2x)';
      expect(shouldShowOrderWhatsAppNotices({ notes: painelNotes })).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ notes: mcpNotes })).toBe(false);
    });

    it('NÃO mostra para o marcador em payment.notes (escritor do painel, firebaseCatalogOrderService.ts:363)', () => {
      expect(shouldShowOrderWhatsAppNotices({
        payment: { notes: 'Pedido criado a partir da Lojinha (LJ-0007)' } as any,
      })).toBe(false);
      // escritor MCP/AI grava payment.notes: null — não esconde por esse sinal
      expect(shouldShowOrderWhatsAppNotices({ payment: { notes: null } as any })).toBe(true);
    });

    it('NÃO mostra quando o id está no vínculo reverso (catalogOrders.convertedOrderId); mostra quando ausente', () => {
      const converted = new Set(['ord-conv-1', 'ord-conv-2']);
      expect(shouldShowOrderWhatsAppNotices({ id: 'ord-conv-1' }, converted)).toBe(false);
      expect(shouldShowOrderWhatsAppNotices({ id: 'ord-manual-9' }, converted)).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ id: 'ord-conv-1' })).toBe(true); // sem o conjunto, esse sinal não se aplica
      expect(shouldShowOrderWhatsAppNotices({ id: 'ord-conv-1' }, ['ord-conv-1'])).toBe(false); // array também aceito
      expect(shouldShowOrderWhatsAppNotices({ id: 'ord-conv-1' }, new Set<string>())).toBe(true);
    });

    it('FALSO-POSITIVO: pedido manual que menciona "lojinha" casualmente nas notes MOSTRA a seção', () => {
      expect(shouldShowOrderWhatsAppNotices({ notes: 'Cliente viu na lojinha e pediu igual' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ notes: 'Entregar junto com o item da lojinha' })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ notes: 'Origem: Lojinha Online' })).toBe(true); // sem o colchete estruturado
      expect(shouldShowOrderWhatsAppNotices({ payment: { notes: 'pagou metade, resto na lojinha' } as any })).toBe(true);
    });

    it('tipos inesperados em notes/payment/id não quebram o gate', () => {
      expect(shouldShowOrderWhatsAppNotices({ notes: 123 as any })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ notes: { texto: 'x' } as any })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ notes: null })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ payment: 'x' as any })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ id: 42 as any }, new Set(['42']))).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: 123 as any })).toBe(true);
      expect(shouldShowOrderWhatsAppNotices({ source: { v: 'store' } as any })).toBe(true);
    });
  });

  describe('template salvo vazio = usar o padrão (explícito)', () => {
    const def = ORDER_NOTICE_DEFINITIONS['order-ready'].defaultTemplate;

    it('template ausente, vazio ou só espaços resolve para o texto padrão', () => {
      expect(resolveOrderNoticeTemplate(undefined, def)).toBe(def);
      expect(resolveOrderNoticeTemplate(null, def)).toBe(def);
      expect(resolveOrderNoticeTemplate('', def)).toBe(def);
      expect(resolveOrderNoticeTemplate('   \n  ', def)).toBe(def);
    });

    it('template salvo com conteúdo é respeitado como está', () => {
      expect(resolveOrderNoticeTemplate('Oi {nome}!', def)).toBe('Oi {nome}!');
      expect(resolveOrderNoticeTemplate('  Oi {nome}!  ', def)).toBe('  Oi {nome}!  ');
    });

    it('template vazio interpolado a partir do padrão nunca gera mensagem vazia', () => {
      const resolved = resolveOrderNoticeTemplate('', def);
      const message = interpolateOrderNoticeTemplate(resolved, baseOrder);
      expect(message).toContain('Mariana Silva');
      expect(getOrderNoticeSendError({ phone: '11999998888', message })).toBeNull();
    });
  });

  describe('aviso inline de telefone', () => {
    it('telefone ausente/vazio gera aviso de telefone não cadastrado', () => {
      expect(getOrderNoticePhoneWarning(undefined)).toContain('não tem telefone');
      expect(getOrderNoticePhoneWarning('')).toContain('não tem telefone');
      expect(getOrderNoticePhoneWarning('   ')).toContain('não tem telefone');
    });

    it('telefone PRESENTE mas inválido gera aviso inline de telefone inválido', () => {
      expect(getOrderNoticePhoneWarning('123')).toContain('inválido');
      expect(getOrderNoticePhoneWarning('999998888')).toContain('inválido');
      expect(getOrderNoticePhoneWarning('abcdefghij')).toContain('inválido');
    });

    it('telefone válido não gera aviso', () => {
      expect(getOrderNoticePhoneWarning('11999998888')).toBeNull();
      expect(getOrderNoticePhoneWarning('+55 (11) 99999-8888')).toBeNull();
    });

    it('regressão rodada 3 (bloqueio A): telefone persistido como número/objeto devolve o aviso de INVÁLIDO, sem lançar', () => {
      expect(getOrderNoticePhoneWarning(5511999998888 as unknown as string)).toContain('inválido');
      expect(getOrderNoticePhoneWarning({} as unknown as string)).toContain('inválido');
      expect(getOrderNoticePhoneWarning(0 as unknown as string)).toContain('inválido');
    });

    it('regressão rodada 3: telefone null continua sendo ausência (aviso de não cadastrado)', () => {
      expect(getOrderNoticePhoneWarning(null)).toContain('não tem telefone');
    });
  });

  describe('interpolação de variáveis', () => {
    it('interpola {nome}, {produto}, {valor} e {data de entrega} dos dados do pedido', () => {
      const message = interpolateOrderNoticeTemplate(
        'Olá, {nome}! Seu pedido de {produto} no valor de {valor} fica pronto em {data de entrega}.',
        baseOrder,
      );
      expect(message).toContain('Mariana Silva');
      expect(message).toContain('Agenda Personalizada 2026');
      expect(message).toContain('R$\u00A0135,00');
      expect(message).toContain('20 de dezembro de 2026');
      expect(message).not.toContain('{nome}');
      expect(message).not.toContain('{data de entrega}');
    });

    it('usa os itens do pedido para {produto} quando há items', () => {
      const message = interpolateOrderNoticeTemplate('{produto}', {
        ...baseOrder,
        items: [{ name: 'Caneca Esmaltada', quantity: 2, unitPrice: 35 }],
      });
      expect(message).toBe('Caneca Esmaltada (2x)');
    });

    it('variáveis ausentes no pedido viram texto vazio', () => {
      const message = interpolateOrderNoticeTemplate(
        'Olá, {nome}! Entrega: {data de entrega}.',
        { ...baseOrder, customerName: '', deliveryDate: '' },
      );
      expect(message).toBe('Olá, ! Entrega: .');
    });

    it('preserva variáveis desconhecidas para correção do modelo', () => {
      expect(interpolateOrderNoticeTemplate('Código {codigo}', baseOrder)).toBe('Código {codigo}');
    });

    it('regressão: template ausente (undefined/null) devolve vazio, sem lançar', () => {
      expect(interpolateOrderNoticeTemplate(undefined as unknown as string, baseOrder)).toBe('');
      expect(interpolateOrderNoticeTemplate(null as unknown as string, baseOrder)).toBe('');
      expect(interpolateOrderNoticeTemplate(42 as unknown as string, baseOrder)).toBe('');
    });

    it('templates padrão dos três avisos fixos interpolam sem deixar variáveis conhecidas', () => {
      for (const definition of Object.values(ORDER_NOTICE_DEFINITIONS)) {
        const message = interpolateOrderNoticeTemplate(definition.defaultTemplate, baseOrder, 'Luisices');
        expect(message).not.toContain('{nome}');
        expect(message).not.toContain('{produto}');
        expect(message).not.toContain('{valor}');
        expect(message).not.toContain('{data de entrega}');
        expect(message).toContain('Mariana Silva');
      }
    });
  });

  describe('seleção de imagem por tipo de aviso', () => {
    it('cada aviso fixo usa a sua arte oficial', () => {
      expect(resolveOrderNoticeImage('order-ready', 'none')?.imagePath).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
      expect(resolveOrderNoticeImage('pickup-reminder', 'none')?.imagePath).toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');
      expect(resolveOrderNoticeImage('payment-received', 'none')?.imagePath).toBe('/images/whatsapp-avisos/pagamento-recebido.jpg');
    });

    it('aviso personalizado usa a imagem escolhida entre as três oficiais', () => {
      expect(resolveOrderNoticeImage('custom', 'order-ready')?.imageFilename).toBe('pedido-pronto.jpg');
      expect(resolveOrderNoticeImage('custom', 'pickup-reminder')?.imageFilename).toBe('lembrete-retirada.jpg');
      expect(resolveOrderNoticeImage('custom', 'payment-received')?.imageFilename).toBe('pagamento-recebido.jpg');
    });

    it('aviso personalizado sem imagem retorna null (envio só de texto)', () => {
      expect(resolveOrderNoticeImage('custom', 'none')).toBeNull();
    });
  });

  describe('arte efetiva com imagem personalizada enviada', () => {
    const uploaded = {
      url: 'https://cdn-dev.luisices.com.br/users/user-1/whatsapp-notices/abcdef0123456789.webp?alt=media&token=x',
      hash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    };

    it('no Personalizado, a imagem enviada é a arte — mesmo com arte oficial escolhida no seletor', () => {
      const effective = resolveEffectiveOrderNoticeImage('custom', 'order-ready', uploaded);
      expect(effective?.imagePath).toBe(uploaded.url);
      expect(effective?.imageFilename).toBe('aviso-personalizado-abcdef012345.webp');
      expect(effective?.label).toBe('Personalizado');
    });

    it('no Personalizado sem imagem enviada, vale a arte oficial (ou nenhuma)', () => {
      expect(resolveEffectiveOrderNoticeImage('custom', 'pickup-reminder', null)?.imagePath)
        .toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');
      expect(resolveEffectiveOrderNoticeImage('custom', 'none', null)).toBeNull();
      expect(resolveEffectiveOrderNoticeImage('custom', 'none', undefined)).toBeNull();
    });

    it('nos avisos fixos, a imagem enviada é ignorada (pertence ao Personalizado)', () => {
      expect(resolveEffectiveOrderNoticeImage('order-ready', 'none', uploaded)?.imagePath)
        .toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
      expect(resolveEffectiveOrderNoticeImage('payment-received', 'none', uploaded)?.imageFilename)
        .toBe('pagamento-recebido.jpg');
    });

    it('com a imagem enviada, o modo de envio destrava como com uma arte oficial', () => {
      const effective = resolveEffectiveOrderNoticeImage('custom', 'none', uploaded);
      const mode = resolveOrderNoticeSendMode({
        hasImage: !!effective,
        imageLoadFailed: false,
        sendWithTextChoice: false,
      });
      expect(mode.lockReason).toBeNull();
      expect(mode.sendWithText).toBe(false);
      expect(mode.badgeLabel).toBe('Só a arte');
    });
  });

  describe('validação de envio', () => {
    it('telefone válido e texto preenchido permitem o envio', () => {
      expect(getOrderNoticeSendError({ phone: '11999998888', message: 'Seu pedido está pronto!' })).toBeNull();
      expect(getOrderNoticeSendError({ phone: '+55 (11) 99999-8888', message: 'Oi' })).toBeNull();
    });

    it('texto personalizado vazio bloqueia o envio', () => {
      const error = getOrderNoticeSendError({ phone: '11999998888', message: '   ' });
      expect(error).toBe('Escreva a mensagem do aviso antes de enviar.');
    });

    it('telefone ausente ou inválido bloqueia o envio', () => {
      expect(getOrderNoticeSendError({ phone: '', message: 'Oi' })).toContain('telefone válido');
      expect(getOrderNoticeSendError({ phone: undefined, message: 'Oi' })).toContain('telefone válido');
      expect(getOrderNoticeSendError({ phone: '123', message: 'Oi' })).toContain('telefone válido');
      expect(isValidWhatsAppPhone('11999998888')).toBe(true);
      expect(isValidWhatsAppPhone('123')).toBe(false);
      expect(isValidWhatsAppPhone('')).toBe(false);
    });
  });
});

// Células incorporadas dos testes adversariais do revisor independente
// (arquivo solto removido após a incorporação à suíte da feature).
describe('Avisos de WhatsApp do pedido — células adversariais incorporadas', () => {
  describe('telefone — matriz', () => {
    const cases: Array<[any, boolean]> = [
      ['11999998888', true],
      ['+55 (11) 99999-8888', true],
      ['5511999998888', true],
      ['(11) 3333-4444', true],
      ['', false],
      [undefined, false],
      [null, false],
      ['123', false],
      ['999998888', false],
      ['12345678', false],
      ['551199999888899', false],
      ['+54 9 11 5555-5555', false],
      ['55 11 99999-8888 ramal 9', false],
      ['abcdefghij', false],
    ];
    it.each(cases)('phone %s => %s', (phone, expected) => {
      expect(isValidWhatsAppPhone(phone)).toBe(expected);
    });
    it('erro de envio prioriza telefone sobre mensagem vazia', () => {
      expect(getOrderNoticeSendError({ phone: '', message: '' })).toContain('telefone');
    });
  });

  describe('interpolação — casos extremos', () => {
    const fullOrder = {
      customerName: 'Mariana Silva',
      productName: 'Agenda 2026',
      items: undefined as any,
      price: 135,
      deliveryDate: '2026-12-20',
    };
    it('valor zero vira R$ 0,00 (não some)', () => {
      expect(interpolateOrderNoticeTemplate('{valor}', { ...fullOrder, price: 0 })).toContain('0,00');
    });
    it('data inválida vira vazio, sem "Invalid Date"', () => {
      expect(interpolateOrderNoticeTemplate('[{data de entrega}]', { ...fullOrder, deliveryDate: 'abc' })).toBe('[]');
    });
    it('variável com maiúsculas e espaços interpola: { NOME }', () => {
      expect(interpolateOrderNoticeTemplate('{ NOME }', fullOrder)).toBe('Mariana Silva');
    });
    it('texto personalizado só espaços bloqueia', () => {
      expect(getOrderNoticeSendError({ phone: '11999998888', message: '   \n  ' })).toContain('Escreva');
    });
  });

  describe('imagem — matriz completa', () => {
    it('fixos ignoram customImageChoice; custom × cada imagem × nenhuma', () => {
      expect(resolveOrderNoticeImage('order-ready', 'payment-received')?.imageFilename).toBe('pedido-pronto.jpg');
      expect(resolveOrderNoticeImage('custom', 'order-ready')?.imageFilename).toBe('pedido-pronto.jpg');
      expect(resolveOrderNoticeImage('custom', 'pickup-reminder')?.imageFilename).toBe('lembrete-retirada.jpg');
      expect(resolveOrderNoticeImage('custom', 'payment-received')?.imageFilename).toBe('pagamento-recebido.jpg');
      expect(resolveOrderNoticeImage('custom', 'none')).toBeNull();
    });
  });
});

describe('shareFileOrWhatsApp — células adversariais incorporadas', () => {
  const navBackup = globalThis.navigator;
  function setNavigator(value: any) {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  }
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { setNavigator(navBackup); });

  const file = new File(['x'], 'pedido-pronto.jpg', { type: 'image/jpeg' });

  it('canShare(files)=true + share ok => shared, sem fallback', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator({ canShare: () => true, share, userAgent: 'test' });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file });
    expect(res.status).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('share rejeita com AbortError => cancelled', async () => {
    const err = new Error('cancel'); err.name = 'AbortError';
    setNavigator({ canShare: () => true, share: vi.fn().mockRejectedValue(err), userAgent: 'test' });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file });
    expect(res.status).toBe('cancelled');
  });

  it('canShare(files)=false => fallback desktop, baixa e abre WhatsApp', async () => {
    const downloadFile = vi.fn();
    const openSpy = vi.fn();
    (globalThis as any).window = { open: openSpy };
    setNavigator({ canShare: () => false, share: vi.fn(), userAgent: 'desktop', clipboard: undefined });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file, downloadFile });
    expect(res.status).toBe('fallback');
    if (res.status === 'fallback') expect(res.copiedToClipboard).toBe(false);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('sem arquivo => text-opened, sem download (base do fallback só-texto)', async () => {
    const openSpy = vi.fn();
    (globalThis as any).window = { open: openSpy };
    setNavigator({ userAgent: 'desktop' });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file: null });
    expect(res.status).toBe('text-opened');
    expect(openSpy).toHaveBeenCalledTimes(1);
    const url = String(openSpy.mock.calls[0][0]);
    expect(url).toContain('5511999998888');
    expect(url).toContain(encodeURIComponent('oi'));
  });
});

describe('Avisos de WhatsApp do pedido — gate FAIL-CLOSED (estado do vínculo reverso)', () => {
  const manualOrder = { id: 'ord-manual-1' };
  const convertedIds = new Set(['ord-conv-1']);

  it('loading → pedido manual ESCONDE a seção', () => {
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'loading', convertedIds)).toBe(false);
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'loading', new Set())).toBe(false);
  });

  it('denied → pedido manual ESCONDE a seção (sem permissão de loja, trade-off aceito)', () => {
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'denied', new Set())).toBe(false);
  });

  it('error → pedido manual ESCONDE a seção', () => {
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'error', new Set())).toBe(false);
  });

  it('ready + manual sem nenhum sinal de lojinha → MOSTRA', () => {
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'ready', convertedIds)).toBe(true);
    expect(shouldShowOrderWhatsAppNoticesFailClosed(manualOrder, 'ready', new Set())).toBe(true);
  });

  it('ready + legado com marcador nas notes → ESCONDE', () => {
    const legacy = { id: 'ord-legado-1', notes: '[Origem: Lojinha Online • Código LJ1] resto das notas' };
    expect(shouldShowOrderWhatsAppNoticesFailClosed(legacy, 'ready', new Set())).toBe(false);
  });

  it('ready + legado com notes EDITADAS (sem marcador) mas id no conjunto → ESCONDE (célula do veto)', () => {
    const legacyEdited = {
      id: 'ord-conv-1',
      notes: 'Observação reescrita pela equipe depois da conversão',
      payment: { notes: 'anotação de pagamento reescrita' },
    };
    expect(shouldShowOrderWhatsAppNoticesFailClosed(legacyEdited, 'ready', convertedIds)).toBe(false);
  });

  it('ready + id fora do conjunto + notes editadas + sem source/catalogOrderId → MOSTRA (indistinguível de manual; comportamento esperado do desenho)', () => {
    // Sem marcador, sem source/catalogOrderId e fora do conjunto COMPLETO,
    // não existe sinal que distinga este pedido de um manual — o desenho
    // aceita mostrá-lo. O que o fail-closed garante é que esta célula só é
    // alcançada com o conjunto completo em estado ready.
    const indistinguishable = {
      id: 'ord-fora-do-conjunto',
      notes: 'Observação reescrita pela equipe depois da conversão',
      payment: { notes: null },
    };
    expect(shouldShowOrderWhatsAppNoticesFailClosed(indistinguishable, 'ready', convertedIds)).toBe(true);
  });

  it('ready não salva pedido com qualquer sinal de lojinha (sinais 1–3 continuam valendo)', () => {
    expect(shouldShowOrderWhatsAppNoticesFailClosed({ id: 'x1', source: ' STORE ' }, 'ready', new Set())).toBe(false);
    expect(shouldShowOrderWhatsAppNoticesFailClosed({ id: 'x2', catalogOrderId: 'cat-9' }, 'ready', new Set())).toBe(false);
    expect(shouldShowOrderWhatsAppNoticesFailClosed({ id: 'x3', payment: { notes: 'Pedido criado a partir da Lojinha (LJ9)' } }, 'ready', new Set())).toBe(false);
  });

  it('nenhum estado não-ready mostra a seção, nem para pedido sem id e sem sinais', () => {
    for (const state of ['loading', 'denied', 'error'] as const) {
      expect(shouldShowOrderWhatsAppNoticesFailClosed({}, state, new Set())).toBe(false);
    }
  });
});

describe('Vínculo reverso — paginação fail-closed (loadAllConvertedCatalogOrderIds)', () => {
  /** fetchPage falso: páginas encadeadas por cursor numérico (índice da página). */
  function pagedFetcher(pages: string[][]): FetchConvertedCatalogOrderIdsPage {
    return async (cursor) => {
      const index = cursor === null ? 0 : (cursor as number);
      const ids = pages[index] ?? [];
      const isLast = index >= pages.length - 1;
      return { convertedOrderIds: ids, nextCursor: isLast ? null : index + 1 };
    };
  }

  it('monta o conjunto COMPLETO com mais de uma página e resolve ready', async () => {
    const fetchPage = pagedFetcher([['a', 'b'], ['c'], ['d', 'e']]);
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('ready');
    expect([...result.ids].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('página única vazia → ready com conjunto vazio (legítimo, diferente de denied)', async () => {
    const result = await loadAllConvertedCatalogOrderIds(pagedFetcher([[]]));
    expect(result.state).toBe('ready');
    expect(result.ids.size).toBe(0);
  });

  it('falha na página 2 → estado error e conjunto VAZIO (nunca ready parcial)', async () => {
    const fetchPage: FetchConvertedCatalogOrderIdsPage = async (cursor) => {
      if (cursor === null) return { convertedOrderIds: ['a', 'b'], nextCursor: 1 };
      throw new Error('falha de rede na página 2');
    };
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('error');
    expect(result.ids.size).toBe(0);
  });

  it('falha na primeira página → error, conjunto vazio', async () => {
    const result = await loadAllConvertedCatalogOrderIds(async () => {
      throw new Error('unavailable');
    });
    expect(result.state).toBe('error');
    expect(result.ids.size).toBe(0);
  });

  it('permission-denied (código) → estado denied, distinguível de ready-vazio', async () => {
    const err = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    const result = await loadAllConvertedCatalogOrderIds(async () => { throw err; });
    expect(result.state).toBe('denied');
    expect(result.ids.size).toBe(0);
  });

  it('permission-denied (só pela mensagem) → estado denied', async () => {
    const result = await loadAllConvertedCatalogOrderIds(async () => {
      throw new Error('insufficient permissions for this operation');
    });
    expect(result.state).toBe('denied');
  });

  it('permission-denied no MEIO da paginação → denied, sem conjunto parcial', async () => {
    const err = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    const fetchPage: FetchConvertedCatalogOrderIdsPage = async (cursor) => {
      if (cursor === null) return { convertedOrderIds: ['a'], nextCursor: 1 };
      throw err;
    };
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('denied');
    expect(result.ids.size).toBe(0);
  });

  it('cursor que não avança → error (proteção contra loop infinito)', async () => {
    const fetchPage: FetchConvertedCatalogOrderIdsPage = async () => ({
      convertedOrderIds: ['a'],
      nextCursor: 'sempre-o-mesmo',
    });
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('error');
    expect(result.ids.size).toBe(0);
  });

  it('ignora valores que não são string não-vazia vindos das páginas', async () => {
    const fetchPage: FetchConvertedCatalogOrderIdsPage = async () => ({
      convertedOrderIds: ['ok-1', '', null, undefined, 42, { id: 'x' }],
      nextCursor: null,
    });
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('ready');
    expect([...result.ids]).toEqual(['ok-1']);
  });

  it('chama as páginas em sequência, passando o cursor da página anterior', async () => {
    const seen: unknown[] = [];
    const fetchPage: FetchConvertedCatalogOrderIdsPage = async (cursor) => {
      seen.push(cursor);
      if (cursor === null) return { convertedOrderIds: ['a'], nextCursor: 'cur-1' };
      if (cursor === 'cur-1') return { convertedOrderIds: ['b'], nextCursor: 'cur-2' };
      return { convertedOrderIds: ['c'], nextCursor: null };
    };
    const result = await loadAllConvertedCatalogOrderIds(fetchPage);
    expect(result.state).toBe('ready');
    expect(seen).toEqual([null, 'cur-1', 'cur-2']);
    expect([...result.ids].sort()).toEqual(['a', 'b', 'c']);
  });
});

// Correções dos achados do Codex no PR #387 (os dois P2 são do componente
// de avisos; as células abaixo cobrem as costuras puras do envio).
describe('Correções do Codex no PR #387 — achado 2: rascunho editado dos avisos fixos é interpolado no envio', () => {
  it('variáveis digitadas à mão no rascunho editado ({empresa}, {data de entrega}) NÃO vão literais para o cliente', () => {
    const editedDraft =
      'Olá, {nome}! A {empresa} confirma: seu pedido de {produto} no valor de {valor} fica pronto em {data de entrega}.';
    const sent = resolveOrderNoticeSendMessage(editedDraft, baseOrder, 'Luisices');
    expect(sent).toContain('Mariana Silva');
    expect(sent).toContain('Luisices');
    expect(sent).toContain('Agenda Personalizada 2026');
    expect(sent).toContain('R$\u00A0135,00');
    expect(sent).toContain('20 de dezembro de 2026');
    expect(sent).not.toContain('{empresa}');
    expect(sent).not.toContain('{data de entrega}');
    expect(sent).not.toContain('{nome}');
  });

  it('edição sobre o texto já interpolado + variável nova ao final também interpola', () => {
    // A operadora edita o texto exibido (já interpolado) e acrescenta {empresa}:
    const edited = 'Olá, Mariana Silva! Seu pedido está pronto! — {empresa}';
    const sent = resolveOrderNoticeSendMessage(edited, baseOrder, 'Luisices');
    expect(sent).toBe('Olá, Mariana Silva! Seu pedido está pronto! — Luisices');
  });

  it('é idempotente para texto já interpolado (personalizado e fixo sem edição)', () => {
    const alreadyInterpolated = 'Olá, Mariana Silva! Seu pedido de Agenda Personalizada 2026 está pronto!';
    expect(resolveOrderNoticeSendMessage(alreadyInterpolated, baseOrder, 'Luisices')).toBe(alreadyInterpolated);
  });

  it('variável desconhecida digitada no rascunho é preservada (não some nem quebra)', () => {
    expect(resolveOrderNoticeSendMessage('Código do pedido: {codigo}', baseOrder, 'Luisices'))
      .toBe('Código do pedido: {codigo}');
  });

  it('{empresa} sem nome da empresa vira vazio, como nas demais variáveis ausentes', () => {
    expect(resolveOrderNoticeSendMessage('Até logo! {empresa}', baseOrder, undefined)).toBe('Até logo!');
  });
});

describe('Correções do Codex no PR #387 — achado 1: arte pré-carregada antes do clique (fetchWhatsAppImageFile)', () => {
  const fetchBackup = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = fetchBackup;
    vi.restoreAllMocks();
  });

  it('baixa a arte e devolve blob + File prontos, com nome e tipo da arte oficial', async () => {
    const blob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => blob }) as any;
    const prepared = await fetchWhatsAppImageFile('/images/whatsapp-avisos/pedido-pronto.jpg', 'pedido-pronto.jpg');
    expect(prepared).not.toBeNull();
    expect(prepared!.blob).toBe(blob);
    expect(prepared!.file).toBeInstanceOf(File);
    expect(prepared!.file.name).toBe('pedido-pronto.jpg');
    expect(prepared!.file.type).toBe('image/jpeg');
    expect(globalThis.fetch).toHaveBeenCalledWith('/images/whatsapp-avisos/pedido-pronto.jpg');
  });

  it('resposta não-ok devolve null (quem chama mantém o fallback só-texto)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, blob: async () => new Blob([]) }) as any;
    expect(await fetchWhatsAppImageFile('/images/whatsapp-avisos/pedido-pronto.jpg', 'pedido-pronto.jpg')).toBeNull();
  });

  it('fetch rejeitado (rede lenta/caída) devolve null, sem lançar', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network')) as any;
    expect(await fetchWhatsAppImageFile('/images/whatsapp-avisos/pedido-pronto.jpg', 'pedido-pronto.jpg')).toBeNull();
  });
});

describe('Correções do Codex no PR #387 — achado 1: janela bloqueada não vira sucesso', () => {
  const navBackup = globalThis.navigator;
  function setNavigator(value: any) {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  }
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { setNavigator(navBackup); });

  const file = new File(['x'], 'pedido-pronto.jpg', { type: 'image/jpeg' });

  it('só texto + window.open bloqueado (null) => text-opened com windowOpened=false e feedback de ERRO', async () => {
    (globalThis as any).window = { open: vi.fn().mockReturnValue(null) };
    setNavigator({ userAgent: 'desktop' });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file: null });
    expect(res.status).toBe('text-opened');
    if (res.status === 'text-opened') expect(res.windowOpened).toBe(false);
    const feedback = resolveShareFeedback(res);
    expect(feedback?.tone).toBe('error');
    expect(feedback?.message).toContain('bloqueou');
  });

  it('só texto + window.open ok => windowOpened=true e feedback de sucesso', async () => {
    (globalThis as any).window = { open: vi.fn().mockReturnValue({}) };
    setNavigator({ userAgent: 'desktop' });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file: null });
    expect(res.status).toBe('text-opened');
    if (res.status === 'text-opened') expect(res.windowOpened).toBe(true);
    expect(resolveShareFeedback(res)?.tone).toBe('success');
  });

  it('share rejeita com NotAllowedError (ativação expirada) + janela bloqueada => fallback windowOpened=false e feedback de ERRO (cenário do achado)', async () => {
    const err = new Error('not allowed'); err.name = 'NotAllowedError';
    (globalThis as any).window = { open: vi.fn().mockReturnValue(null) };
    setNavigator({ canShare: () => true, share: vi.fn().mockRejectedValue(err), userAgent: 'desktop', clipboard: undefined });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file, downloadFile: vi.fn() });
    expect(res.status).toBe('fallback');
    if (res.status === 'fallback') expect(res.windowOpened).toBe(false);
    const feedback = resolveShareFeedback(res);
    expect(feedback?.tone).toBe('error');
    expect(feedback?.message).toContain('bloqueou');
  });

  it('share rejeita + janela abre no fallback => windowOpened=true e feedback de sucesso (a abertura foi real)', async () => {
    const err = new Error('not allowed'); err.name = 'NotAllowedError';
    (globalThis as any).window = { open: vi.fn().mockReturnValue({}) };
    setNavigator({ canShare: () => true, share: vi.fn().mockRejectedValue(err), userAgent: 'desktop', clipboard: undefined });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file, downloadFile: vi.fn() });
    expect(res.status).toBe('fallback');
    if (res.status === 'fallback') expect(res.windowOpened).toBe(true);
    expect(resolveShareFeedback(res)?.tone).toBe('success');
  });

  it('fallback com imagem copiada + janela bloqueada => erro orientando colar manualmente (não sucesso)', async () => {
    (globalThis as any).window = { open: vi.fn().mockReturnValue(null) };
    (globalThis as any).ClipboardItem = class { constructor(public data: any) {} };
    setNavigator({
      canShare: () => false,
      userAgent: 'desktop',
      clipboard: { write: vi.fn().mockResolvedValue(undefined) },
    });
    const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'oi', file, downloadFile: vi.fn() });
    expect(res.status).toBe('fallback');
    if (res.status === 'fallback') {
      expect(res.copiedToClipboard).toBe(true);
      expect(res.windowOpened).toBe(false);
    }
    const feedback = resolveShareFeedback(res);
    expect(feedback?.tone).toBe('error');
    expect(feedback?.message).toContain('cole na conversa');
  });
});

// Refinamentos pedidos pelo Caio em 2026-12-21 (branch feat/whatsapp-avisos-ajustes).
describe('Refinamento 1 — texto OPCIONAL no envio quando há arte', () => {
  describe('validação (getOrderNoticeSendError com hasImage)', () => {
    it('texto vazio/só espaços + arte selecionada → envio LIBERADO (só a imagem)', () => {
      expect(getOrderNoticeSendError({ phone: '11999998888', message: '', hasImage: true })).toBeNull();
      expect(getOrderNoticeSendError({ phone: '11999998888', message: '   \n  ', hasImage: true })).toBeNull();
    });

    it('texto vazio + SEM arte → bloqueado (personalizado sem imagem e sem texto)', () => {
      expect(getOrderNoticeSendError({ phone: '11999998888', message: '', hasImage: false }))
        .toBe('Escreva a mensagem do aviso antes de enviar.');
      // hasImage omitido se comporta como false (caminho só-texto de sempre)
      expect(getOrderNoticeSendError({ phone: '11999998888', message: '' }))
        .toBe('Escreva a mensagem do aviso antes de enviar.');
    });

    it('telefone inválido continua bloqueando mesmo com arte e texto vazio', () => {
      expect(getOrderNoticeSendError({ phone: '123', message: '', hasImage: true })).toContain('telefone válido');
      expect(getOrderNoticeSendError({ phone: '', message: '', hasImage: true })).toContain('telefone válido');
    });

    it('texto preenchido segue liberado com ou sem arte', () => {
      expect(getOrderNoticeSendError({ phone: '11999998888', message: 'Oi', hasImage: true })).toBeNull();
      expect(getOrderNoticeSendError({ phone: '11999998888', message: 'Oi', hasImage: false })).toBeNull();
    });
  });

  describe('shareFileOrWhatsApp com mensagem vazia', () => {
    const navBackup = globalThis.navigator;
    function setNavigator(value: any) {
      Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
    }
    beforeEach(() => { vi.restoreAllMocks(); });
    afterEach(() => { setNavigator(navBackup); });

    const file = new File(['x'], 'pedido-pronto.jpg', { type: 'image/jpeg' });

    it('compartilhamento nativo com arte e SEM texto: share recebe SÓ o arquivo (sem o campo text)', async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      setNavigator({ canShare: () => true, share, userAgent: 'test' });
      const res = await shareFileOrWhatsApp({ phone: '11999998888', message: '   ', file });
      expect(res.status).toBe('shared');
      expect(share).toHaveBeenCalledTimes(1);
      const shareData = share.mock.calls[0][0];
      expect(shareData).not.toHaveProperty('text');
      expect(shareData.files).toEqual([file]);
    });

    it('compartilhamento nativo com arte e texto: share recebe o texto (comportamento de sempre)', async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      setNavigator({ canShare: () => true, share, userAgent: 'test' });
      const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'Seu pedido está pronto!', file });
      expect(res.status).toBe('shared');
      expect(share.mock.calls[0][0].text).toBe('Seu pedido está pronto!');
    });

    it('fallback desktop com arte e SEM texto: abre a conversa SEM o parâmetro text', async () => {
      const downloadFile = vi.fn();
      const openSpy = vi.fn().mockReturnValue({});
      (globalThis as any).window = { open: openSpy };
      setNavigator({ canShare: () => false, share: vi.fn(), userAgent: 'desktop', clipboard: undefined });
      const res = await shareFileOrWhatsApp({ phone: '11999998888', message: '', file, downloadFile });
      expect(res.status).toBe('fallback');
      if (res.status === 'fallback') expect(res.windowOpened).toBe(true);
      expect(downloadFile).toHaveBeenCalledTimes(1);
      const url = String(openSpy.mock.calls[0][0]);
      expect(url).toContain('5511999998888');
      expect(url).not.toContain('text=');
    });

    it('fallback desktop com arte e texto: abre o WhatsApp COM o texto (comportamento de sempre)', async () => {
      const openSpy = vi.fn().mockReturnValue({});
      (globalThis as any).window = { open: openSpy };
      setNavigator({ canShare: () => false, share: vi.fn(), userAgent: 'desktop', clipboard: undefined });
      const res = await shareFileOrWhatsApp({ phone: '11999998888', message: 'Oi', file, downloadFile: vi.fn() });
      expect(res.status).toBe('fallback');
      const url = String(openSpy.mock.calls[0][0]);
      expect(url).toContain(`text=${encodeURIComponent('Oi')}`);
    });

    it('sem arte e sem texto: abre só a conversa, sem parâmetro text (caminho defensivo)', async () => {
      const openSpy = vi.fn().mockReturnValue({});
      (globalThis as any).window = { open: openSpy };
      setNavigator({ userAgent: 'desktop' });
      const res = await shareFileOrWhatsApp({ phone: '11999998888', message: '', file: null });
      expect(res.status).toBe('text-opened');
      const url = String(openSpy.mock.calls[0][0]);
      expect(url).toContain('5511999998888');
      expect(url).not.toContain('text=');
    });
  });
});

describe('Refinamento 2 — aviso pré-marcado automático pelo status do pedido (suggestOrderNoticeSelection)', () => {
  // "Agora" fixo: segunda, 2026-12-21 15:00 UTC.
  const NOW = new Date('2026-12-21T15:00:00.000Z');
  const sug = (partial: any = {}) => suggestOrderNoticeSelection({ deliveryDate: '2026-12-31', ...partial }, NOW);
  const paid = { payment: { status: 'paid' } };
  const readyAt = (iso: string) => ({
    status: 'completed',
    productionWorkflow: { steps: { packaging: { completed: true, completedAt: iso } } },
  });

  it('regra 1 isolada: pronto recente (pela conclusão da embalagem) → Pedido pronto', () => {
    expect(sug(readyAt('2026-12-21T10:00:00.000Z'))).toBe('order-ready'); // pronto há 5h
  });

  it('regra 1 via updatedAt quando não há workflow de produção', () => {
    expect(sug({ status: 'completed', updatedAt: '2026-12-20T16:00:00.000Z' })).toBe('order-ready'); // 23h
  });

  it('regra 2 por TEMPO: pronto há mais de 2 dias → Lembrete de retirada (mesmo com data de entrega futura)', () => {
    expect(sug(readyAt('2026-12-18T14:00:00.000Z'))).toBe('pickup-reminder'); // 3 dias e 1h
  });

  it('regra 2 por DATA VENCIDA: pronto recente mas entrega/retirada já passou → Lembrete de retirada', () => {
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), deliveryDate: '2026-12-20' })).toBe('pickup-reminder');
  });

  it('fronteira: pronto há EXATAMENTE 2 dias ainda é Pedido pronto; 2 dias + 1s já é Lembrete', () => {
    expect(sug(readyAt('2026-12-19T15:00:00.000Z'))).toBe('order-ready');
    expect(sug(readyAt('2026-12-19T14:59:59.000Z'))).toBe('pickup-reminder');
  });

  it('data de entrega de HOJE não é vencida → Pedido pronto', () => {
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), deliveryDate: '2026-12-21' })).toBe('order-ready');
  });

  it('sinal de "pronto desde quando": packaging.completedAt tem prioridade sobre updatedAt', () => {
    // embalagem recente + updatedAt antigo → manda a embalagem (recente)
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), updatedAt: '2026-12-15T10:00:00.000Z' })).toBe('order-ready');
    // embalagem antiga + updatedAt recente → manda a embalagem (antiga)
    expect(sug({ ...readyAt('2026-12-17T10:00:00.000Z'), updatedAt: '2026-12-21T10:00:00.000Z' })).toBe('pickup-reminder');
  });

  it('conflito de prioridade: pronto + pago + data vencida → Lembrete (não Pagamento recebido)', () => {
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), ...paid, deliveryDate: '2026-12-19' })).toBe('pickup-reminder');
  });

  it('conflito de prioridade: pronto + pago + recente → Pedido pronto (não Pagamento recebido)', () => {
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), ...paid })).toBe('order-ready');
  });

  it('regra 3 isolada: pago e ainda NÃO pronto (pending ou in-progress) → Pagamento recebido', () => {
    expect(sug({ status: 'pending', ...paid })).toBe('payment-received');
    expect(sug({ status: 'in-progress', ...paid })).toBe('payment-received');
  });

  it('em produção/pendente SEM pagamento quitado → nenhuma sugestão', () => {
    expect(sug({ status: 'in-progress' })).toBeNull();
    expect(sug({ status: 'pending' })).toBeNull();
    expect(sug({ status: 'in-progress', payment: { status: 'partial' } })).toBeNull();
    expect(sug({ status: 'pending', payment: { status: 'pending' } })).toBeNull();
    expect(sug({ status: 'pending', payment: null })).toBeNull();
  });

  it('entregue (shippingStatus delivered) → nenhuma sugestão, mesmo pronto e vencido', () => {
    expect(sug({ ...readyAt('2026-12-17T10:00:00.000Z'), shippingStatus: 'delivered', deliveryDate: '2026-12-19' })).toBeNull();
  });

  it('arquivado → nenhuma sugestão (ciclo encerrado)', () => {
    expect(sug({ ...readyAt('2026-12-21T10:00:00.000Z'), isArchived: true })).toBeNull();
  });

  it('cancelado → nenhuma sugestão, mesmo pago', () => {
    expect(sug({ status: 'cancelled', ...paid })).toBeNull();
  });

  it('pronto sem NENHUM sinal de data (sem workflow, sem updatedAt, sem deliveryDate) → Pedido pronto', () => {
    expect(sug({ status: 'completed', deliveryDate: '' })).toBe('order-ready');
  });

  it('entrada vazia ou sem status conhecido → nenhuma sugestão, sem quebrar', () => {
    expect(suggestOrderNoticeSelection(null as any, NOW)).toBeNull();
    expect(suggestOrderNoticeSelection({}, NOW)).toBeNull();
    expect(sug({ status: 'desconhecido' })).toBeNull();
  });
});

describe('Correções do Codex no PR #387 — resolveShareFeedback (matriz de honestidade)', () => {
  it('shared/cancelled não geram toast', () => {
    expect(resolveShareFeedback({ status: 'shared' })).toBeNull();
    expect(resolveShareFeedback({ status: 'cancelled' })).toBeNull();
  });

  it('text-opened com abertura real e arte carregada => sucesso padrão', () => {
    const fb = resolveShareFeedback({ status: 'text-opened', windowOpened: true });
    expect(fb?.tone).toBe('success');
    expect(fb?.message).toContain('WhatsApp aberto com a mensagem');
  });

  it('text-opened com abertura real mas arte falhou => sucesso avisando que foi só a mensagem', () => {
    const fb = resolveShareFeedback({ status: 'text-opened', windowOpened: true }, { imageLoadFailed: true });
    expect(fb?.tone).toBe('success');
    expect(fb?.message).toContain('só com a mensagem');
  });

  it('fallback aberto com cópia => sucesso "copiada e baixada"; sem cópia => sucesso "baixada"', () => {
    expect(resolveShareFeedback({ status: 'fallback', copiedToClipboard: true, windowOpened: true })?.message)
      .toContain('copiada e baixada');
    expect(resolveShareFeedback({ status: 'fallback', copiedToClipboard: false, windowOpened: true })?.message)
      .toContain('baixada para anexar');
  });
});

// Nova UX da seção (menu suspenso + checkbox de modo): o padrão é enviar
// SÓ A IMAGEM; o texto entra por opt-in explícito, sem apagar a caixa.
describe('Modo de envio — checkbox "Enviar com o texto" (resolveOrderNoticeSendMode)', () => {
  it('PADRÃO: com arte carregada e checkbox desmarcado → só a arte (sem trava)', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: true, imageLoadFailed: false, sendWithTextChoice: false });
    expect(mode.lockReason).toBeNull();
    expect(mode.sendWithText).toBe(false);
    expect(mode.badgeLabel).toBe('Só a arte');
    expect(mode.hint).toBe('Só a arte será enviada. O texto fica guardado na caixa, sem apagar.');
  });

  it('OPT-IN: checkbox marcado → arte + texto, sem trava', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: true, imageLoadFailed: false, sendWithTextChoice: true });
    expect(mode.lockReason).toBeNull();
    expect(mode.sendWithText).toBe(true);
    expect(mode.badgeLabel).toBe('Arte + texto');
    expect(mode.hint).toBe('A arte vai junto com o texto da caixa.');
  });

  it('TRAVA sem imagem (personalizado "Sem imagem"): força o texto mesmo com o checkbox desmarcado', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: false, imageLoadFailed: false, sendWithTextChoice: false });
    expect(mode.lockReason).toBe('no-image');
    expect(mode.sendWithText).toBe(true);
    expect(mode.badgeLabel).toBe('Somente texto');
    expect(mode.hint).toBe('Sem imagem, o aviso vai só com o texto.');
  });

  it('TRAVA arte quebrada: força o texto e o selo diz "Somente texto" (é o que será enviado de fato)', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: true, imageLoadFailed: true, sendWithTextChoice: false });
    expect(mode.lockReason).toBe('image-load-failed');
    expect(mode.sendWithText).toBe(true);
    expect(mode.badgeLabel).toBe('Somente texto');
    expect(mode.hint).toBe('A arte não carregou, então o aviso vai só com o texto.');
  });

  it('sem imagem tem prioridade sobre arte quebrada (personalizado sem imagem nem tenta carregar)', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: false, imageLoadFailed: true, sendWithTextChoice: true });
    expect(mode.lockReason).toBe('no-image');
    expect(mode.badgeLabel).toBe('Somente texto');
  });

  it('com trava ativa, a escolha do checkbox é ignorada no modo efetivo (sempre com texto)', () => {
    expect(resolveOrderNoticeSendMode({ hasImage: false, imageLoadFailed: false, sendWithTextChoice: false }).sendWithText).toBe(true);
    expect(resolveOrderNoticeSendMode({ hasImage: true, imageLoadFailed: true, sendWithTextChoice: false }).sendWithText).toBe(true);
  });
});

describe('Texto EFETIVO do envio por modo (getOrderNoticeEffectiveMessage)', () => {
  const draft = 'Olá, {nome}! Seu pedido de {produto} está pronto!';
  const interpolated = resolveOrderNoticeSendMessage(draft, baseOrder, 'Luisices');

  it('modo com texto: envia a mensagem interpolada (variáveis resolvidas)', () => {
    const effective = getOrderNoticeEffectiveMessage(interpolated, true);
    expect(effective).toContain('Mariana Silva');
    expect(effective).toContain('Agenda Personalizada 2026');
    expect(effective).not.toContain('{nome}');
    expect(getOrderNoticeSendError({ phone: '11999998888', message: effective, hasImage: true })).toBeNull();
  });

  it('modo só-imagem: a mensagem efetiva é VAZIA e o envio segue liberado com arte (regra do #389)', () => {
    const effective = getOrderNoticeEffectiveMessage(interpolated, false);
    expect(effective).toBe('');
    expect(getOrderNoticeSendError({ phone: '11999998888', message: effective, hasImage: true })).toBeNull();
  });

  it('personalizado sem imagem (travado com texto): rascunho vazio continua bloqueado', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: false, imageLoadFailed: false, sendWithTextChoice: false });
    const effective = getOrderNoticeEffectiveMessage(resolveOrderNoticeSendMessage('', baseOrder), mode.sendWithText);
    expect(effective).toBe('');
    expect(getOrderNoticeSendError({ phone: '11999998888', message: effective, hasImage: false }))
      .toBe('Escreva a mensagem do aviso antes de enviar.');
  });

  it('personalizado sem imagem com texto escrito: envia o texto interpolado', () => {
    const mode = resolveOrderNoticeSendMode({ hasImage: false, imageLoadFailed: false, sendWithTextChoice: false });
    const effective = getOrderNoticeEffectiveMessage(
      resolveOrderNoticeSendMessage('Oi, {nome}! Novidade no seu pedido.', baseOrder),
      mode.sendWithText,
    );
    expect(effective).toBe('Oi, Mariana Silva! Novidade no seu pedido.');
    expect(getOrderNoticeSendError({ phone: '11999998888', message: effective, hasImage: false })).toBeNull();
  });
});

describe('Modelos salvos de avisos (whatsappNotices)', () => {
  const tpl = (partial: Partial<SavedOrderNoticeTemplate>): SavedOrderNoticeTemplate => ({
    id: 'tpl-1',
    name: 'Natal',
    text: 'Feliz Natal, {nome}!',
    image: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    ...partial,
  });

  describe('valor de seleção saved:<id>', () => {
    it('monta e reconhece o valor de um modelo salvo (ida e volta)', () => {
      expect(savedOrderNoticeSelectionValue('abc123')).toBe('saved:abc123');
      expect(parseSavedOrderNoticeSelection('saved:abc123')).toBe('abc123');
    });

    it('não confunde avisos fixos, o editor nem valores vazios com modelo salvo', () => {
      expect(parseSavedOrderNoticeSelection('order-ready')).toBeNull();
      expect(parseSavedOrderNoticeSelection('custom')).toBeNull();
      expect(parseSavedOrderNoticeSelection('saved:')).toBeNull();
      expect(parseSavedOrderNoticeSelection('')).toBeNull();
      expect(parseSavedOrderNoticeSelection(null)).toBeNull();
      expect(parseSavedOrderNoticeSelection(undefined)).toBeNull();
    });
  });

  describe('arte do modelo salvo', () => {
    it('sem imagem, a arte é null (aviso só com texto)', () => {
      expect(resolveSavedOrderNoticeImage(tpl({ image: null }))).toBeNull();
    });

    it('regressão rodada 3 (varredura): caminho da imagem persistido com tipo errado cai no nome de arquivo padrão, sem lançar', () => {
      for (const badPath of [42, { segment: 'arte.webp' }] as unknown as string[]) {
        const image = resolveSavedOrderNoticeImage(
          tpl({ image: { url: 'https://cdn.example/arte.webp', path: badPath } }),
        );
        expect(image?.imagePath).toBe('https://cdn.example/arte.webp');
        expect(image?.imageFilename).toBe('aviso-personalizado.webp');
      }
    });

    it('com imagem, a arte usa a URL do modelo, o nome dele como rótulo e o nome do objeto dele como nome do arquivo', () => {
      const image = resolveSavedOrderNoticeImage(
        tpl({
          name: 'Dia das Mães',
          image: {
            url: 'https://cdn.example/arte.webp',
            path: 'users/user-1/whatsapp-notices/templates/dia_20das_20m_c3_a3es-' + 'a'.repeat(32) + '.webp',
          },
        }),
      );
      expect(image).toEqual({
        imagePath: 'https://cdn.example/arte.webp',
        imageFilename: 'dia_20das_20m_c3_a3es-' + 'a'.repeat(32) + '.webp',
        label: 'Dia das Mães',
      });
    });
  });

  describe('validação do modelo a salvar', () => {
    it('nome vazio ou só espaços é bloqueado', () => {
      expect(validateSavedOrderNoticeTemplateInput({ name: '', text: 'Oi', hasImage: false }))
        .toBe('Dê um nome ao modelo para salvá-lo.');
      expect(validateSavedOrderNoticeTemplateInput({ name: '   ', text: 'Oi', hasImage: false }))
        .toBe('Dê um nome ao modelo para salvá-lo.');
    });

    it('nome acima de 60 caracteres é bloqueado', () => {
      expect(validateSavedOrderNoticeTemplateInput({ name: 'a'.repeat(61), text: 'Oi', hasImage: false }))
        .toContain('no máximo 60 caracteres');
    });

    it('texto vazio SEM imagem é bloqueado; COM imagem, salva (a arte é o conteúdo)', () => {
      expect(validateSavedOrderNoticeTemplateInput({ name: 'Natal', text: '  ', hasImage: false }))
        .toBe('Escreva o texto do aviso ou envie uma imagem para salvar o modelo.');
      expect(validateSavedOrderNoticeTemplateInput({ name: 'Natal', text: '', hasImage: true })).toBeNull();
    });

    it('texto acima de 4000 caracteres é bloqueado', () => {
      expect(validateSavedOrderNoticeTemplateInput({ name: 'Natal', text: 'a'.repeat(4001), hasImage: true }))
        .toContain('no máximo 4000 caracteres');
    });

    it('modelo válido (nome + texto) passa', () => {
      expect(validateSavedOrderNoticeTemplateInput({ name: 'Natal', text: 'Feliz Natal!', hasImage: false })).toBeNull();
    });
  });

  describe('nome duplicado', () => {
    const existing = [tpl({ id: '1', name: 'Natal' }), tpl({ id: '2', name: 'Dia das Mães' })];

    it('normaliza espaços das pontas e duplicados internos', () => {
      expect(normalizeSavedOrderNoticeName('  Volta   às  aulas ')).toBe('Volta às aulas');
    });

    it('detecta duplicado sem distinguir caixa nem espaços sobrando', () => {
      expect(findSavedOrderNoticeTemplateByName(existing, 'natal')?.id).toBe('1');
      expect(findSavedOrderNoticeTemplateByName(existing, '  NATAL ')?.id).toBe('1');
      expect(findSavedOrderNoticeTemplateByName(existing, 'dia das mães')?.id).toBe('2');
      expect(findSavedOrderNoticeTemplateByName(existing, 'Páscoa')).toBeNull();
    });

    it('a mensagem de duplicado cita o nome já salvo', () => {
      expect(getSavedOrderNoticeDuplicateNameError(existing, 'natal'))
        .toBe('Já existe um modelo chamado "Natal". Escolha outro nome.');
      expect(getSavedOrderNoticeDuplicateNameError(existing, 'Páscoa')).toBeNull();
    });

    it('REGRESSÃO (revisor interno #402): nome visualmente idêntico em NFC × NFD é o MESMO nome (duplicado)', () => {
      const nfc = 'P\u00e1scoa'; // á composto (U+00E1) — Windows/Android
      const nfd = 'Pa\u0301scoa'; // a + acento combinante (U+0301) — macOS/iOS, colagens
      expect(nfc).not.toBe(nfd); // bytes diferentes, glifos idênticos
      const withNfc = [tpl({ id: savedOrderNoticeTemplateIdForName(nfc), name: nfc })];
      // A busca de duplicado enxerga o NFD como o mesmo nome…
      expect(findSavedOrderNoticeTemplateByName(withNfc, nfd)?.id).toBe(withNfc[0].id);
      expect(getSavedOrderNoticeDuplicateNameError(withNfc, nfd)).not.toBeNull();
      // …e a normalização entrega a forma composta nos dois casos.
      expect(normalizeSavedOrderNoticeName(nfd)).toBe(nfc);
    });
  });

  describe('ID determinístico do modelo (unicidade atômica do nome — Codex #402)', () => {
    it('deriva o ID da chave do nome: ASCII direto, o resto vira _ + hex do byte UTF-8', () => {
      expect(savedOrderNoticeTemplateIdForName('Natal')).toBe('natal');
      expect(savedOrderNoticeTemplateIdForName('Dia das Mães')).toBe('dia_20das_20m_c3_a3es');
      expect(savedOrderNoticeTemplateIdForName('Volta às aulas')).toBe('volta_20_c3_a0s_20aulas');
    });

    it('é insensível a caixa e a espaços sobrando, como a comparação de duplicado', () => {
      expect(savedOrderNoticeTemplateIdForName('  NATAL ')).toBe(savedOrderNoticeTemplateIdForName('Natal'));
      expect(savedOrderNoticeTemplateIdForName('Dia   das  Mães')).toBe(savedOrderNoticeTemplateIdForName('Dia das Mães'));
    });

    it('é injetivo: nomes que só diferem por separador/caixa de caractere especial NÃO colidem', () => {
      expect(savedOrderNoticeTemplateIdForName('A B')).not.toBe(savedOrderNoticeTemplateIdForName('A-B'));
      expect(savedOrderNoticeTemplateIdForName('a_b')).not.toBe(savedOrderNoticeTemplateIdForName('a b'));
      expect(savedOrderNoticeTemplateIdForName('Aniversário!')).not.toBe(savedOrderNoticeTemplateIdForName('Aniversário'));
    });

    it('REGRESSÃO (revisor interno #402): a codificação é injetiva nos pares traiçoeiros (espaço×literal, sublinhado×escape, acento×sem acento)', () => {
      const pairs: Array<[string, string]> = [
        ['a b', 'a_20b'],
        ['a_b', 'a_5f'],
        ['_', '_5f'],
        ['São Paulo', 'Sao Paulo'],
        ['A!', 'A_21'],
        ['Natal 🎄', 'Natal'],
      ];
      for (const [left, right] of pairs) {
        expect(
          savedOrderNoticeTemplateIdForName(left),
          `"${left}" × "${right}" não podem colidir`,
        ).not.toBe(savedOrderNoticeTemplateIdForName(right));
      }
      // E a identidade É a chave sem caixa: caixa/espaços das pontas colidem de propósito.
      expect(savedOrderNoticeTemplateIdForName('Natal')).toBe(savedOrderNoticeTemplateIdForName(' NATAL '));
    });

    it('REGRESSÃO (revisor interno #402): o ID de um nome em NFD é o MESMO do nome em NFC', () => {
      const nfc = 'P\u00e1scoa';
      const nfd = 'Pa\u0301scoa';
      expect(savedOrderNoticeTemplateIdForName(nfd)).toBe(savedOrderNoticeTemplateIdForName(nfc));
    });

    it('o resultado usa só o alfabeto [a-z0-9_] exigido pelas regras, mesmo com emoji e acento', () => {
      for (const name of ['Natal 🎄', 'Páscoa 🐰', 'Dia das Mães', '100% Afeto', 'A/B']) {
        expect(savedOrderNoticeTemplateIdForName(name)).toMatch(/^[a-z0-9_]+$/);
      }
    });
  });

  describe('ordenação estável da lista', () => {
    it('ordena por criação (mais antigo primeiro), sem carimbo por último e nome como desempate', () => {
      const sorted = sortSavedOrderNoticeTemplates([
        tpl({ id: 'c', name: 'Carnaval', createdAt: '2026-12-03T10:00:00.000Z' }),
        tpl({ id: 'a', name: 'Ano Novo', createdAt: '2026-12-01T10:00:00.000Z' }),
        tpl({ id: 'z', name: 'Zumbi', createdAt: null }),
        tpl({ id: 'b', name: 'Black Friday', createdAt: '2026-12-01T10:00:00.000Z' }),
        tpl({ id: 'y', name: 'Yoga', createdAt: null }),
      ]);
      expect(sorted.map((t) => t.id)).toEqual(['a', 'b', 'c', 'y', 'z']);
    });

    it('não muta o array de entrada', () => {
      const input = [tpl({ id: '2', createdAt: '2026-12-02T10:00:00.000Z' }), tpl({ id: '1' })];
      const sorted = sortSavedOrderNoticeTemplates(input);
      expect(input.map((t) => t.id)).toEqual(['2', '1']);
      expect(sorted.map((t) => t.id)).toEqual(['1', '2']);
    });

    it('regressão rodada 3 (varredura): nome persistido não-string não lança e ordena como texto vazio', () => {
      const sorted = sortSavedOrderNoticeTemplates([
        tpl({ id: 'b', name: 'Bruno', createdAt: null }),
        tpl({ id: 'n', name: 42 as unknown as string, createdAt: null }),
        tpl({ id: 'a', name: 'Ana', createdAt: null }),
        tpl({ id: 'o', name: { first: 'Zé' } as unknown as string, createdAt: null }),
      ]);
      expect(sorted.map((t) => t.id)).toEqual(['n', 'o', 'a', 'b']);
    });
  });
});
