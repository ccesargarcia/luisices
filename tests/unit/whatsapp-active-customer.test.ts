import { describe, it, expect } from 'vitest';
import { resolveWhatsAppActiveCustomer } from '../../src/app/utils/whatsappActiveCustomer';
import { Customer, WhatsAppConversation } from '../../src/app/types';

/**
 * Regressão do 403 "Conversa fora do parceiro ou sem vínculo confirmado.":
 * a resolução do cliente ativo da tela /whatsapp casava o cliente SOMENTE
 * por telefone (primeiro da lista), ignorando o customerId gravado na
 * conversa. Com o mesmo telefone cadastrado como cliente de dois parceiros,
 * o painel ligava a conversa ao cliente do parceiro errado e o servidor
 * (authorizeChat) recusava o envio — mesmo para admin.
 *
 * Contrato: o vínculo gravado na conversa MANDA quando ele resolve na
 * lista de clientes carregada; a busca por telefone é o fallback. Se o
 * vínculo gravado NÃO resolve na lista (cliente apagado ou fora do
 * escopo carregado), vale exatamente o comportamento anterior — a
 * inversão não pode quebrar um envio que hoje funciona (ex.: vínculo
 * apagado + match válido por telefone).
 *
 * Follow-up P2-2 do PR #440: o documento da conversa vem da fonte
 * dedicada por ID (`chatDoc`, tri-estado), nunca da lista de conversas
 * com `limit(100)` — fora do top-100, o documento sumia da antiga fonte
 * (`conversations.find` na página) e a resolução recaía no match por
 * telefone, revivendo o 403 acima. Documento resolvido como inexistente
 * (`chatDoc: null`, conversa sintetizada) decide pelo cliente casado
 * por telefone; fonte ainda não resolvida (`chatDoc: undefined`) não
 * presume cliente nenhum.
 */

const PHONE = '5511975526876';

const customerA = {
  id: 'cust-a',
  name: 'Cliente Da Amanda',
  phone: '(11) 97552-6876',
} as unknown as Customer;

const customerB = {
  id: 'cust-b',
  name: 'Cliente Do Caio',
  phone: '(11) 97552-6876',
} as unknown as Customer;

function chat(partial: Record<string, unknown>): WhatsAppConversation {
  return {
    id: PHONE,
    phone: PHONE,
    customerName: 'Nome Gravado Na Conversa',
    lastMessageText: '',
    lastMessageTimestamp: '',
    lastMessageSender: 'customer',
    unreadCount: 0,
    ...partial,
  } as unknown as WhatsAppConversation;
}

describe('resolveWhatsAppActiveCustomer — o vínculo da conversa manda', () => {
  it('conversa com vínculo de A × lista com cliente de mesmo telefone de B: escolhe o de A', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      // B aparece primeiro na lista: é o que o find por telefone pegaria.
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBe('cust-a');
    // Nome exibido vem do registro da conversa quando o vínculo dela é usado.
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
    expect(resolved.phone).toBe(PHONE);
  });

  it('vínculo de A × registro da conversa sem nome: nome vem do cliente vinculado', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a', customerName: '' }),
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Cliente Da Amanda');
  });

  it('conversa sem vínculo × match por telefone: usa o match', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: undefined }),
      customers: [customerB],
    });
    expect(resolved.customerId).toBe('cust-b');
    expect(resolved.name).toBe('Cliente Do Caio');
    expect(resolved.phone).toBe(customerB.phone);
  });

  it('conversa com vínculo × sem match por telefone: usa o vínculo com o nome da conversa', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      customers: [],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
    expect(resolved.phone).toBe(PHONE);
  });

  it('sem vínculo e sem match: identidade pelo telefone', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: undefined, customerName: '' }),
      customers: [],
    });
    expect(resolved.customerId).toBeUndefined();
    expect(resolved.name).toBe(PHONE);
    expect(resolved.phone).toBe(PHONE);
  });

  it('sem vínculo, sem match, mas conversa tem nome gravado: usa o nome da conversa', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: null, customerName: 'Contato Avulso' }),
      customers: [],
    });
    expect(resolved.customerId).toBeUndefined();
    expect(resolved.name).toBe('Contato Avulso');
  });

  it('vínculo de cliente APAGADO (fora da lista) × match válido por telefone: usa o match (não quebra envio que hoje funciona)', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-apagado' }),
      customers: [customerB],
    });
    expect(resolved.customerId).toBe('cust-b');
    expect(resolved.name).toBe('Cliente Do Caio');
  });

  it('customerId persistido não-string é tratado como sem vínculo (guarda de tipo)', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 42 }),
      customers: [customerB],
    });
    expect(resolved.customerId).toBe('cust-b');
  });

  it('sem documento (chatDoc null — sintetizada) × match por telefone: usa o match', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: null,
      customers: [customerB],
    });
    expect(resolved.customerId).toBe('cust-b');
    expect(resolved.name).toBe('Cliente Do Caio');
  });

  it('sem documento (chatDoc null — sintetizada) × sem match: identidade pelo telefone', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: null,
      customers: [],
    });
    expect(resolved.customerId).toBeUndefined();
    expect(resolved.name).toBe(PHONE);
  });
});

describe('resolveWhatsAppActiveCustomer — vínculo com o telefone do cliente editado (P2 do Codex no PR #438)', () => {
  // O cliente vinculado mudou de número DEPOIS que o vínculo foi gravado:
  // o telefone atual dele não é mais o da conversa. Preferir o vínculo
  // velho faz o send.js rejeitar TODO envio com "Cliente não
  // corresponde ao telefone informado." (ele confere o telefone ATUAL do
  // cliente passado) — antes do PR #438, o match por telefone permitia
  // enviar. O vínculo só manda quando o telefone dele confere com o da
  // conversa; divergindo, vale o match por telefone (o servidor revalida
  // no authorizeChat, sem perda de segurança).
  const linkedEdited = {
    id: 'cust-a',
    name: 'Cliente Da Amanda',
    phone: '(11) 98888-0000',
  } as unknown as Customer;

  // Outro cliente — inclusive do mesmo parceiro — hoje corresponde ao
  // telefone da conversa.
  const currentMatch = {
    id: 'cust-b',
    name: 'Cliente Atual Do Telefone',
    phone: '(11) 97552-6876',
  } as unknown as Customer;

  it('vínculo resolvido com telefone DIVERGENTE × match válido: o match vence', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      customers: [linkedEdited, currentMatch],
    });
    expect(resolved.customerId).toBe('cust-b');
    expect(resolved.name).toBe('Cliente Atual Do Telefone');
    expect(resolved.phone).toBe(currentMatch.phone);
  });

  it('vínculo resolvido com telefone DIVERGENTE × sem match: comportamento atual preservado (vínculo como gravado)', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      customers: [linkedEdited],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
    expect(resolved.phone).toBe(PHONE);
  });

  it('vínculo com telefone batendo SEM o DDI 55 × match por telefone: o vínculo vence', () => {
    const linkedSemDdi = {
      id: 'cust-a',
      name: 'Cliente Da Amanda',
      phone: '11975526876',
    } as unknown as Customer;
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      customers: [currentMatch, linkedSemDdi],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
    expect(resolved.phone).toBe(PHONE);
  });

  it('vínculo com telefone batendo COM máscara × match por telefone: o vínculo vence', () => {
    const linkedMascarado = {
      id: 'cust-a',
      name: 'Cliente Da Amanda',
      phone: '(11) 97552-6876',
    } as unknown as Customer;
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      customers: [currentMatch, linkedMascarado],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
  });
});

describe('resolveWhatsAppActiveCustomer — fonte dedicada tri-estado (follow-up P2-2 do PR #440)', () => {
  // A célula do defeito: o documento da conversa existe e grava o
  // vínculo para cust-a, mas está FORA do top-100 da assinatura da
  // lista. Com a fonte antiga (`conversations.find` sobre a lista com
  // teto), a página passava `conversation: undefined` e o resolver
  // escolhia cust-b — o primeiro match por telefone, cliente de outro
  // dono — e o envio morria no 403 do authorizeChat. Com a fonte
  // dedicada, o documento chega por ID, sem lista nenhuma no caminho.
  it('documento fora do top-100 (só a fonte dedicada o enxerga) × duplicado entre donos: o vínculo do documento manda', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: 'cust-a' }),
      // B primeiro na base: é o que o match por telefone pegaria.
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBe('cust-a');
    expect(resolved.name).toBe('Nome Gravado Na Conversa');
    expect(resolved.phone).toBe(PHONE);
  });

  it('documento presente sem vínculo × duplicado entre donos: match por telefone (comportamento pré-porte preservado)', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: chat({ customerId: undefined }),
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBe('cust-b');
  });

  it('fonte dedicada NÃO resolvida (chatDoc undefined) × match disponível: nenhum cliente é presumido', () => {
    // Presumir pelo telefone era a célula do defeito: um vínculo
    // gravado ainda em voo pode apontar para outro cliente. Enquanto a
    // fonte não resolve, vale a identidade crua do telefone — e a
    // guarda da página preserva a identidade já resolvida do telefone.
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: undefined,
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBeUndefined();
    expect(resolved.name).toBe(PHONE);
    expect(resolved.phone).toBe(PHONE);
  });

  it('fonte dedicada NÃO resolvida (chatDoc omitido) × sem clientes: identidade crua do telefone', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      customers: [],
    });
    expect(resolved.customerId).toBeUndefined();
    expect(resolved.name).toBe(PHONE);
  });

  it('sem documento (chatDoc null) × duplicado entre donos: a sintetizada segue o primeiro cliente casado (o mesmo do merge da lista)', () => {
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone: PHONE,
      chatDoc: null,
      customers: [customerB, customerA],
    });
    expect(resolved.customerId).toBe('cust-b');
    expect(resolved.name).toBe('Cliente Do Caio');
  });

  it('coerência da matriz: customerId resolvido é sempre o vínculo gravado ou um cliente da base — nunca um terceiro', () => {
    const scenarios: Array<{
      chatDoc: ReturnType<typeof chat> | null | undefined;
      customers: Customer[];
    }> = [
      { chatDoc: chat({ customerId: 'cust-a' }), customers: [customerB, customerA] },
      { chatDoc: chat({ customerId: 'cust-a' }), customers: [customerB] },
      { chatDoc: chat({ customerId: 'cust-apagado' }), customers: [customerB] },
      { chatDoc: chat({ customerId: undefined }), customers: [customerB, customerA] },
      { chatDoc: null, customers: [customerB, customerA] },
      { chatDoc: null, customers: [] },
      { chatDoc: undefined, customers: [customerB, customerA] },
    ];
    for (const s of scenarios) {
      const resolved = resolveWhatsAppActiveCustomer({
        selectedPhone: PHONE,
        chatDoc: s.chatDoc,
        customers: s.customers,
      });
      if (resolved.customerId !== undefined) {
        const fromBase = s.customers.some((c) => c.id === resolved.customerId);
        const fromLink =
          s.chatDoc != null && (s.chatDoc as any).customerId === resolved.customerId;
        expect(fromBase || fromLink).toBe(true);
      }
      // Exibição e envio consomem a MESMA resolução: o nome exibido é o
      // do registro da conversa, o do cliente resolvido ou o telefone —
      // nunca o nome de um cliente diferente do customerId resolvido.
      if (resolved.customerId && resolved.name !== 'Nome Gravado Na Conversa') {
        const owner = s.customers.find((c) => c.id === resolved.customerId);
        expect(owner?.name).toBe(resolved.name);
      }
    }
  });
});
