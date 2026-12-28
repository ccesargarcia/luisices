import { Customer, WhatsAppConversation } from '../types';
import { asDisplayText, normalizePhoneForWhatsApp } from './whatsapp';

export interface WhatsAppActiveCustomer {
  name: string;
  phone: string;
  customerId?: string;
}

export interface ResolveWhatsAppActiveCustomerParams {
  selectedPhone: string;
  /**
   * Documento da conversa aberta, TRI-ESTADO, vindo da fonte dedicada
   * (`subscribeConversation`, assinatura do documento
   * `whatsapp_chats/<phone>` por ID — a mesma fonte do selo da fase 2):
   * - objeto: o documento resolvido; o vínculo gravado nele decide.
   * - `null`: a fonte resolveu e o documento NÃO existe (conversa
   *   sintetizada a partir do cadastro do cliente).
   * - `undefined`: a fonte ainda NÃO resolveu (assinatura a caminho ou
   *   erro terminal) — nenhuma identidade de cliente é presumida.
   */
  chatDoc?: WhatsAppConversation | null;
  customers: Customer[];
}

/**
 * Resolve o cliente ativo da conversa selecionada na tela /whatsapp.
 *
 * O vínculo gravado na conversa (`whatsapp_chats/<phone>.customerId`) é a
 * fonte primária: é ele que o servidor (authorizeChat) confere contra o
 * dono registrado da conversa no envio. A busca por telefone é fallback
 * para conversas sem vínculo gravado — casar só por telefone ligava a
 * conversa ao cliente do parceiro errado quando o mesmo número é cliente
 * de dois parceiros, e o envio morria no 403 "Conversa fora do parceiro
 * ou sem vínculo confirmado.".
 *
 * Guarda do caso (d): se o vínculo gravado NÃO resolve na lista de
 * clientes carregada (cliente apagado ou fora do escopo carregado), vale
 * o comportamento anterior — match por telefone, e só então o vínculo
 * como estava gravado. Sem isso, um envio que hoje funciona via match
 * válido passaria a falhar com "Cliente não corresponde ao telefone
 * informado." no servidor.
 *
 * Refinamento (P2 do Codex no PR #438): resolver na lista não basta — o
 * vínculo só manda quando o telefone ATUAL do cliente vinculado,
 * normalizado, também bate com o telefone da conversa. Se o cliente
 * mudou de número depois que o vínculo foi gravado, o send.js rejeita
 * todo envio com o vínculo velho ("Cliente não corresponde ao telefone
 * informado.", porque ele confere o telefone atual do cliente passado);
 * nesse caso vale o match por telefone, que o servidor revalida no
 * authorizeChat — sem perda de segurança. Sem match válido, mantém-se o
 * comportamento anterior (vínculo como estava gravado).
 *
 * Fonte do documento (follow-up P2-2 do PR #440): a conversa NÃO vem
 * mais da lista de conversas. A assinatura da lista tem `limit(100)` —
 * o documento fora dos 100 mais recentes sumia da única fonte e o
 * resolver caía no match por telefone, ligando a conversa ao cliente de
 * outro dono com o mesmo número (o sintoma do #438 voltando pela fonte
 * com teto). O documento agora vem da fonte dedicada por ID, no mesmo
 * desenho tri-estado do selo (ver
 * `resolveWhatsAppSelectedConversationReadOnly`): documento resolvido
 * decide pelo vínculo; documento resolvido como inexistente
 * (sintetizada) decide pelo cliente casado por telefone — o mesmo que
 * o merge da lista sintetiza; e enquanto a fonte dedicada não resolve
 * (`undefined`), NENHUM cliente é presumido por telefone: presumir era
 * exatamente a célula do defeito, e um vínculo gravado ainda em voo
 * poderia contradizer o palpite. Nesse estado vale a identidade crua
 * do telefone, e a guarda da página preserva a identidade já resolvida
 * para o mesmo telefone.
 *
 * Função pura extraída da página para ser testável isoladamente
 * (precedente: whatsappConversationMerge.ts).
 */
export function resolveWhatsAppActiveCustomer({
  selectedPhone,
  chatDoc,
  customers,
}: ResolveWhatsAppActiveCustomerParams): WhatsAppActiveCustomer {
  if (chatDoc === undefined) {
    // Fonte dedicada ainda não resolveu: identidade crua do telefone,
    // sem presumir cliente (ver o comentário da função).
    return { name: selectedPhone, phone: selectedPhone, customerId: undefined };
  }
  const conversation = chatDoc;
  const chatName = asDisplayText(conversation?.customerName);
  const chatPhone = asDisplayText(conversation?.phone) || selectedPhone;
  const recordedId =
    typeof conversation?.customerId === 'string' && conversation.customerId
      ? conversation.customerId
      : undefined;

  const phoneMatch = customers.find(
    (c) => normalizePhoneForWhatsApp(c.phone) === selectedPhone
  );

  if (recordedId) {
    const linked = customers.find((c) => c.id === recordedId);
    // `selectedPhone` já é o telefone normalizado da conversa (é contra
    // ele que o match por telefone compara); o telefone do vinculado é
    // normalizado com o mesmo util antes de comparar.
    const linkedPhoneMatches =
      linked != null && normalizePhoneForWhatsApp(linked.phone) === selectedPhone;
    if (linked && linkedPhoneMatches) {
      // Nome exibido vem do registro da conversa quando o vínculo dela é usado.
      return {
        name: chatName || linked.name,
        phone: chatPhone,
        customerId: recordedId,
      };
    }
    if (phoneMatch) {
      return {
        name: phoneMatch.name,
        phone: phoneMatch.phone,
        customerId: phoneMatch.id,
      };
    }
    return {
      name: chatName || selectedPhone,
      phone: chatPhone,
      customerId: recordedId,
    };
  }

  if (phoneMatch) {
    return {
      name: phoneMatch.name,
      phone: phoneMatch.phone,
      customerId: phoneMatch.id,
    };
  }

  return {
    name: chatName || selectedPhone,
    phone: chatPhone,
    customerId: undefined,
  };
}
