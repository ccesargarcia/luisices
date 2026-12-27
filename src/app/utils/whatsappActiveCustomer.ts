import { Customer, WhatsAppConversation } from '../types';
import { asDisplayText, normalizePhoneForWhatsApp } from './whatsapp';

export interface WhatsAppActiveCustomer {
  name: string;
  phone: string;
  customerId?: string;
}

export interface ResolveWhatsAppActiveCustomerParams {
  selectedPhone: string;
  conversation?: WhatsAppConversation | null;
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
 * Função pura extraída da página para ser testável isoladamente
 * (precedente: whatsappConversationMerge.ts).
 */
export function resolveWhatsAppActiveCustomer({
  selectedPhone,
  conversation,
  customers,
}: ResolveWhatsAppActiveCustomerParams): WhatsAppActiveCustomer {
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
