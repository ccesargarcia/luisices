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
    if (linked) {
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
