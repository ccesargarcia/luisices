import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  normalizePhoneForWhatsApp,
  formatPhoneForWhatsApp,
  asDisplayText,
  buildWhatsAppChatUrl,
  openWhatsApp,
  openWhatsAppChat,
  formatPhoneForDisplay,
  generateCatalogOrderWhatsAppMessage,
  generateOrderMessage,
  DEFAULT_ORDER_WHATSAPP_TEMPLATE,
  generateProductInquiryWhatsAppMessage,
  generateBespokeConsultationWhatsAppMessage,
  generateCustomerGreetingWhatsAppUrl,
  generateCustomerBirthdayWhatsAppUrl,
} from '../../src/app/utils/whatsapp';

describe('Utilitários de WhatsApp (whatsapp-utils)', () => {
  describe('generateOrderMessage', () => {
    const order = {
      id: 'order-1', customerName: 'Mariana Silva', customerPhone: '11999998888',
      productName: 'Agenda artesanal', quantity: 2, price: 135, status: 'pending' as const,
      deliveryDate: '2026-12-20', createdAt: '2026-12-01T12:00:00.000Z', userId: 'user-1',
      notes: 'Capa em tons de rosa',
    };

    it('permite definir a mensagem inteira com campos dinâmicos do pedido', () => {
      const message = generateOrderMessage(order, 'Oi {nome}! {empresa}: {quantidade}x {produto} por {valor}. {observacoes}', 'Ateliê da Mari');
      expect(message).toBe('Oi Mariana Silva! Ateliê da Mari: 2x Agenda artesanal por R$ 135,00. 📝 *Observações*\n━━━━━━━━━━━━━━━━━━━━\nCapa em tons de rosa');
    });

    it('mantém o modelo padrão e omite blocos opcionais sem informação', () => {
      const message = generateOrderMessage(order);
      expect(message).toContain('Olá, Mariana Silva!');
      expect(message).toContain('Agenda artesanal');
      expect(message).not.toContain('{pagamento}');
      expect(message).not.toContain('{producao}');
      expect(DEFAULT_ORDER_WHATSAPP_TEMPLATE).toContain('{observacoes}');
    });

    it('preserva campos não reconhecidos para que o usuário possa corrigir o modelo', () => {
      expect(generateOrderMessage(order, 'Código {codigo}')).toBe('Código {codigo}');
    });

    it('template undefined usa o modelo padrão (parâmetro default — item 4 do inventário)', () => {
      const message = generateOrderMessage(order, undefined);
      expect(message).toContain('Olá, Mariana Silva!');
      expect(message).toContain('Agenda artesanal');
    });

    // Bloqueio 3: o default do parâmetro só cobre undefined. Um template
    // truthy não-string vindo das configurações (Firestore) passava por
    // `template || DEFAULT` em openWhatsAppForOrder e quebrava em
    // `template.replace`. Não-string ⇒ modelo padrão, nunca lança.
    it.each([
      ['null', null],
      ['número', 42],
      ['objeto', { texto: 'Oi {nome}' }],
      ['array', ['Oi {nome}']],
      ['boolean', true],
    ])('template %s (não-string) usa o modelo padrão, sem lançar (bloqueio 3)', (_label, template) => {
      const message = generateOrderMessage(order, template as unknown as string);
      expect(message).toBe(generateOrderMessage(order));
      expect(message).toContain('Olá, Mariana Silva!');
    });
  });

  describe('normalizePhoneForWhatsApp', () => {
    it('deve adicionar o DDI 55 do Brasil para números com DDD de 11 dígitos', () => {
      expect(normalizePhoneForWhatsApp('11999998888')).toBe('5511999998888');
      expect(normalizePhoneForWhatsApp('(11) 99999-8888')).toBe('5511999998888');
      expect(normalizePhoneForWhatsApp('11 9 9999-8888')).toBe('5511999998888');
    });

    it('deve adicionar o DDI 55 do Brasil para telefones fixos com DDD de 10 dígitos', () => {
      expect(normalizePhoneForWhatsApp('1133334444')).toBe('551133334444');
      expect(normalizePhoneForWhatsApp('(11) 3333-4444')).toBe('551133334444');
    });

    it('NÃO deve duplicar o DDI caso o número já comece com 55', () => {
      expect(normalizePhoneForWhatsApp('5511999998888')).toBe('5511999998888');
      expect(normalizePhoneForWhatsApp('+55 (11) 99999-8888')).toBe('5511999998888');
    });

    it('deve retornar string vazia para inputs inválidos ou sem dígitos', () => {
      expect(normalizePhoneForWhatsApp('')).toBe('');
      expect(normalizePhoneForWhatsApp('   ')).toBe('');
      expect(normalizePhoneForWhatsApp('abc')).toBe('');
    });
  });

  describe('formatPhoneForDisplay', () => {
    it('deve formatar número com 55 e 9 dígitos para exibição amigável', () => {
      expect(formatPhoneForDisplay('5511999998888')).toBe('(11) 99999-8888');
      expect(formatPhoneForDisplay('11999998888')).toBe('(11) 99999-8888');
    });

    it('deve formatar telefone fixo com 8 dígitos para exibição', () => {
      expect(formatPhoneForDisplay('551133334444')).toBe('(11) 3333-4444');
      expect(formatPhoneForDisplay('1133334444')).toBe('(11) 3333-4444');
    });

    it('deve retornar string vazia para valores nulos ou vazios', () => {
      expect(formatPhoneForDisplay(null)).toBe('');
      expect(formatPhoneForDisplay(undefined)).toBe('');
      expect(formatPhoneForDisplay('')).toBe('');
    });
  });

  describe('generateCatalogOrderWhatsAppMessage', () => {
    it('deve gerar mensagem dinâmica com itens, valores, personalização e prazo calculado', () => {
      const msg = generateCatalogOrderWhatsAppMessage({
        orderCode: 'LJ-1234',
        businessName: 'Luisices',
        items: [
          {
            name: 'Convite Luxo Rosé',
            price: 15.5,
            quantity: 30,
            leadTimeDays: 7,
            customName: 'Helena & Rafael',
          },
          {
            name: 'Menu de Mesa',
            price: 5.0,
            quantity: 30,
            leadTimeDays: 3,
          },
        ],
        subtotal: 615,
        customerNotes: 'Evento dia 25/12',
      });

      expect(msg).toContain('NOVO PEDIDO DA LOJINHA');
      expect(msg).toContain('#LJ-1234');
      expect(msg).toContain('Convite Luxo Rosé');
      expect(msg).toContain('Helena & Rafael');
      expect(msg).toContain('Menu de Mesa');
      expect(msg).toContain('até 7 dias úteis');
      expect(msg).toContain('R$ 615,00');
      expect(msg).toContain('Evento dia 25/12');
    });
  });

  describe('generateProductInquiryWhatsAppMessage', () => {
    it('deve formatar consulta de produto individual com categoria e valor', () => {
      const msg = generateProductInquiryWhatsAppMessage({
        businessName: 'Luisices',
        productName: 'Topo de Bolo Shaker',
        price: 45.0,
        category: 'Festas',
        leadTimeDays: 5,
        customName: 'Bernardo 5 anos',
      });

      expect(msg).toContain('Luisices');
      expect(msg).toContain('Topo de Bolo Shaker');
      expect(msg).toContain('(Festas)');
      expect(msg).toContain('R$ 45,00');
      expect(msg).toContain('até 5 dias úteis');
      expect(msg).toContain('Bernardo 5 anos');
    });
  });

  describe('generateBespokeConsultationWhatsAppMessage', () => {
    it('deve formatar pedido de consultoria sob medida com categoria e data', () => {
      const msg = generateBespokeConsultationWhatsAppMessage({
        businessName: 'Luisices',
        category: 'Casamentos',
        eventDate: '15/10/2026',
        notes: 'Identidade visual completa com monograma em hot stamping',
      });

      expect(msg).toContain('Luisices');
      expect(msg).toContain('categoria *Casamentos*');
      expect(msg).toContain('15/10/2026');
      expect(msg).toContain('Identidade visual completa com monograma em hot stamping');
    });
  });

  describe('generateCustomerGreetingWhatsAppUrl', () => {
    it('deve gerar link seguro wa.me com primeiro nome e saudação de afeto', () => {
      const url = generateCustomerGreetingWhatsAppUrl({
        name: 'Camila Vasconcelos',
        phone: '(11) 98765-4321',
      });

      expect(url).toContain('https://wa.me/5511987654321?text=');
      expect(decodeURIComponent(url)).toContain('Olá, Camila!');
      expect(decodeURIComponent(url)).toContain('Luisices Papelaria de Afeto');
    });

    it('deve retornar string vazia se o telefone for inválido', () => {
      const url = generateCustomerGreetingWhatsAppUrl({
        name: 'Camila Vasconcelos',
        phone: '',
      });
      expect(url).toBe('');
    });
  });

  describe('generateCustomerBirthdayWhatsAppUrl', () => {
    it('deve gerar link wa.me com mensagem festiva e afetuosa de aniversário', () => {
      const url = generateCustomerBirthdayWhatsAppUrl({
        name: 'Juliana Paes',
        phone: '11912345678',
      });

      expect(url).toContain('https://wa.me/5511912345678?text=');
      expect(decodeURIComponent(url)).toContain('🎂 Parabéns, Juliana! Feliz Aniversário! 🎉🎈');
      expect(decodeURIComponent(url)).toContain('carinho especial');
    });
  });
  describe('regressão rodada 3 (bloqueio A): nome persistido não-string nas URLs de saudação/aniversário', () => {
    it('saudação com nome número ou objeto não lança e cai no nome genérico', () => {
      for (const badName of [42, { first: 'Ana' }] as unknown as string[]) {
        const url = generateCustomerGreetingWhatsAppUrl({ name: badName, phone: '11999998888' });
        expect(url).toContain('https://wa.me/5511999998888?text=');
        expect(decodeURIComponent(url)).toContain('Olá, Cliente!');
        expect(decodeURIComponent(url)).not.toContain('Ana');
      }
    });

    it('aniversário com nome número ou objeto não lança e cai no nome genérico', () => {
      for (const badName of [42, { first: 'Ana' }] as unknown as string[]) {
        const url = generateCustomerBirthdayWhatsAppUrl({ name: badName, phone: '11999998888' });
        expect(url).toContain('https://wa.me/5511999998888?text=');
        expect(decodeURIComponent(url)).toContain('Parabéns, Cliente!');
        expect(decodeURIComponent(url)).not.toContain('Ana');
      }
    });

    it('nome válido continua usando o primeiro nome (comportamento preservado)', () => {
      const url = generateCustomerGreetingWhatsAppUrl({ name: '  Maria Silva ', phone: '11999998888' });
      expect(decodeURIComponent(url)).toContain('Olá, Maria!');
    });
  });

  describe('buildWhatsAppChatUrl', () => {
    it('abre a conversa sem texto pré-preenchido para colar nota + legenda', () => {
      const url = buildWhatsAppChatUrl('(11) 99999-8888');
      expect(url).toBe('https://web.whatsapp.com/send?phone=5511999998888');
      expect(url).not.toContain('text=');
    });
  });

  describe('regressão: telefone ausente ou não-string nunca lança (página /whatsapp)', () => {
    it('normalizePhoneForWhatsApp devolve vazio para undefined, null e não-string', () => {
      expect(normalizePhoneForWhatsApp(undefined)).toBe('');
      expect(normalizePhoneForWhatsApp(null)).toBe('');
      expect(normalizePhoneForWhatsApp(11999998888 as unknown as string)).toBe('');
      expect(normalizePhoneForWhatsApp({} as unknown as string)).toBe('');
    });

    it('normalizePhoneForWhatsApp mantém o comportamento para entradas válidas', () => {
      expect(normalizePhoneForWhatsApp('(11) 99999-8888')).toBe('5511999998888');
      expect(normalizePhoneForWhatsApp('+55 11 99999-8888')).toBe('5511999998888');
      expect(normalizePhoneForWhatsApp('1133334444')).toBe('551133334444');
      expect(normalizePhoneForWhatsApp('551133334444')).toBe('551133334444');
    });

    it('formatPhoneForWhatsApp devolve vazio para undefined e null, sem mudar válidos', () => {
      expect(formatPhoneForWhatsApp(undefined)).toBe('');
      expect(formatPhoneForWhatsApp(null)).toBe('');
      expect(formatPhoneForWhatsApp('(11) 99999-8888')).toBe('5511999998888');
      expect(formatPhoneForWhatsApp('1133334444')).toBe('551133334444');
    });

    it('formatPhoneForDisplay devolve vazio para não-string, sem mudar válidos', () => {
      expect(formatPhoneForDisplay(11999998888 as unknown as string)).toBe('');
      expect(formatPhoneForDisplay('5511999998888')).toBe('(11) 99999-8888');
      expect(formatPhoneForDisplay('1133334444')).toBe('(11) 3333-4444');
    });

    // Bloqueio 2 (comportamento INVERTIDO em relação à v1): telefone
    // ausente/inválido NÃO gera URL genérica do WhatsApp — devolve ''.
    it('buildWhatsAppChatUrl com telefone ausente ou inválido devolve vazio (bloqueio 2)', () => {
      expect(buildWhatsAppChatUrl(undefined)).toBe('');
      expect(buildWhatsAppChatUrl(null)).toBe('');
      expect(buildWhatsAppChatUrl('')).toBe('');
      expect(buildWhatsAppChatUrl('abc')).toBe('');
    });

    it('URLs de saudação e aniversário devolvem vazio quando o telefone está ausente', () => {
      expect(generateCustomerGreetingWhatsAppUrl({ name: 'Camila', phone: undefined as unknown as string })).toBe('');
      expect(generateCustomerBirthdayWhatsAppUrl({ name: 'Camila', phone: null as unknown as string })).toBe('');
    });
  });

  describe('asDisplayText (bloqueio 4)', () => {
    it('preserva strings e converte não-strings persistidos em vazio', () => {
      expect(asDisplayText('Mariana')).toBe('Mariana');
      expect(asDisplayText('')).toBe('');
      expect(asDisplayText(undefined)).toBe('');
      expect(asDisplayText(null)).toBe('');
      expect(asDisplayText(42)).toBe('');
      expect(asDisplayText({ nome: 'Mariana' })).toBe('');
      expect(asDisplayText(['Mariana'])).toBe('');
      expect(asDisplayText(true)).toBe('');
    });
  });

  // Bloqueio 2: sem telefone normalizável, abrir WhatsApp genérico é ação
  // morta — openWhatsApp/openWhatsAppChat devolvem null SEM chamar
  // window.open, para o chamador poder dar feedback honesto.

  describe('openWhatsApp/openWhatsAppChat sem telefone não abrem janela (bloqueio 2)', () => {
    const openSpy = vi.fn(() => ({}) as Window);

    beforeEach(() => {
      openSpy.mockClear();
      vi.stubGlobal('window', { open: openSpy });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['vazio', ''],
      ['sem dígitos', 'abc'],
    ])('openWhatsApp com telefone %s devolve null e não chama window.open', (_label, phone) => {
      expect(openWhatsApp(phone as string | null | undefined, 'Oi')).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['vazio', ''],
      ['sem dígitos', 'abc'],
    ])('openWhatsAppChat com telefone %s devolve null e não chama window.open', (_label, phone) => {
      expect(openWhatsAppChat(phone as string | null | undefined)).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('openWhatsApp com telefone válido abre a conversa e devolve a janela', () => {
      const win = openWhatsApp('(11) 99999-8888', 'Oi');
      expect(win).not.toBeNull();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy.mock.calls[0][0]).toContain('phone=5511999998888');
      expect(openSpy.mock.calls[0][1]).toBe('_blank');
    });

    it('openWhatsAppChat com telefone válido abre a conversa e devolve a janela', () => {
      const win = openWhatsAppChat('(11) 99999-8888');
      expect(win).not.toBeNull();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy.mock.calls[0][0]).toBe('https://web.whatsapp.com/send?phone=5511999998888');
    });
  });
});
