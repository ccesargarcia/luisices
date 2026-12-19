/**
 * FAQ determinística da Alexa para o Copiloto.
 *
 * Perguntas informativas inequívocas sobre pareamento, pedido por voz,
 * aprovação e validades não dependem de dados do usuário nem do Gemini.
 * Status específico, erro de conta, ação e pedido concreto retornam null.
 */

const { normalizeMessage } = require('./deterministicRoutes');
const {
  DRAFT_TTL_MINUTES,
  APP_APPROVAL_TTL_MINUTES,
  PAIRING_CODE_TTL_MINUTES,
} = require('../alexa/constants');

const ALEXA_HELP_VERSION = 'v1';

const ALEXA_CONTEXT = /\b(alexa|echo dot|echo show|pedidos? falados?|comandos? de voz|por voz|minha voz|pareamento|parear|vincular)\b/;
const INFORMATIONAL = /^(como|onde|qual|quais|quanto tempo|o que|me explica|explica|explique)\b|\b(como faco|como funciona|onde configuro|onde aprovo|como aprovo|quanto tempo vale|qual (?:e )?(?:o )?(?:nome|prazo|validade))\b/;
const MIXED_OPERATIONAL = /\b(mostre|mostra|liste|lista|listar|entregas|financeiro|resumo|agenda|atrasados|em producao|quanto falta|quais pedidos|pedidos de hoje|pedidos de amanha|entregar hoje|entregar amanha|clientes|estoque|precos)\b/;
const EXCLUDED = /\b(status|esta paread[ao]|esta vinculad[ao]|meu pareamento|minha conta|erro|falha|falhou|nao funciona|nao funcionou|nao consigo|problema|expirou|vencido|aprove esse|aprova esse|aprove o pedido|aprova o pedido|crie|cria|criar pedido para|novo pedido para|pedido #|pedido numero|cliente|maria|joao)\b/;

function isAlexaInformationalQuestion(message = '') {
  const normalized = normalizeMessage(message);
  return Boolean(normalized && normalized.length <= 160
    && ALEXA_CONTEXT.test(normalized)
    && INFORMATIONAL.test(normalized)
    && !EXCLUDED.test(normalized)
    && !MIXED_OPERATIONAL.test(normalized));
}

function pairingAnswer() {
  return [
    '**Vincular sua voz à Alexa**',
    `1. Peça o código de pareamento pela skill da Alexa; ele vale **${PAIRING_CODE_TTL_MINUTES} minutos**.`,
    '2. No Luisices, abra **Configurações > Criação de Pedidos por Alexa**.',
    '3. Informe o código para vincular sua voz à sua conta.',
    'Use o nome de invocação exibido pela skill do seu ambiente; ele pode variar entre dev e produção.',
  ].join('\n');
}

function createByVoiceAnswer() {
  return [
    '**Criar pedido pela Alexa**',
    '1. Chame a skill pelo nome de invocação exibido no seu ambiente e peça para criar um pedido.',
    '2. Informe os dados que a Alexa solicitar; ela resume o rascunho e pede confirmação por voz.',
    `3. O rascunho inicial vale **${DRAFT_TTL_MINUTES} minutos** para coleta/confirmação por voz. Rascunho por voz ainda não é pedido salvo.`,
    '4. Se você encaminhar para aprovação no aplicativo, revise em **Configurações > Pedidos Falados Aguardando Sua Aprovação** e use **Aprovar e Criar Pedido** ou **Descartar**.',
  ].join('\n');
}

function approvalAnswer() {
  return [
    '**Aprovar um pedido falado**',
    'Abra **Configurações > Pedidos Falados Aguardando Sua Aprovação**, revise o rascunho e use **Aprovar e Criar Pedido** ou **Descartar**.',
    `No modo de aprovação pelo aplicativo, ao confirmar o encaminhamento, a validade é renovada para **${APP_APPROVAL_TTL_MINUTES / 60} horas**. Confira sempre a validade exibida no aplicativo.`,
  ].join('\n');
}

function validityAnswer(normalized) {
  if (/\bcodigo\b/.test(normalized)) {
    return `O código de pareamento da Alexa vale **${PAIRING_CODE_TTL_MINUTES} minutos**. Se expirar, gere um novo código pela skill e vincule em **Configurações > Criação de Pedidos por Alexa**.`;
  }
  if (/\b(aprovacao|aprovar|aplicativo|app)\b/.test(normalized)) {
    return `No modo de aprovação pelo aplicativo, ao confirmar o encaminhamento, a validade é renovada para **${APP_APPROVAL_TTL_MINUTES / 60} horas**. O encaminhamento por segurança após falhas de reconhecimento de voz mantém a expiração inicial; confira sempre a validade exibida no aplicativo.`;
  }
  return [
    '**Validades da Alexa**',
    `• Código de pareamento: **${PAIRING_CODE_TTL_MINUTES} minutos**.`,
    `• Rascunho inicial para coleta/confirmação por voz: **${DRAFT_TTL_MINUTES} minutos**.`,
    `• Aprovação pelo aplicativo após confirmar o encaminhamento: **${APP_APPROVAL_TTL_MINUTES / 60} horas**.`,
    'O encaminhamento por segurança após falhas de reconhecimento de voz mantém a expiração inicial; confira sempre a validade exibida no aplicativo.',
  ].join('\n');
}

function matchAlexaHelp(message = '') {
  const normalized = normalizeMessage(message);
  if (!isAlexaInformationalQuestion(message)) return null;

  const asksPairing = /\b(vincular|parear|ligar|conectar)\b.*\b(voz|alexa)\b|\b(voz|alexa)\b.*\b(vincular|parear|ligar|conectar)\b|\b(configurar|configuro) (?:a )?(?:alexa|voz)\b/.test(normalized);
  const asksCreate = /\b(criar|fazer|registrar|montar)\b.*\b(pedidos?|encomenda)\b/.test(normalized)
    && /\b(alexa|voz|falado)\b/.test(normalized);
  const asksApproval = /\b(onde|como)\b.*\b(aprovo|aprovar|aprovacao)\b|\baprovacao\b.*\b(onde|como)\b/.test(normalized);
  const asksValidity = /\b(quanto tempo|qual (?:e )?(?:o )?(?:prazo|validade)|validade|prazo)\b/.test(normalized)
    && /\b(codigo|rascunho|aprovacao|pareamento|pedido falado|alexa)\b/.test(normalized);
  const asksInvocation = /\b(nome de invocacao|como chamo|como chamar|qual (?:e )?o nome)\b.*\b(skill|alexa)\b|\b(skill|alexa)\b.*\b(nome de invocacao|como chamo|como chamar)\b/.test(normalized);

  if (asksCreate && asksPairing) {
    return {
      topic: 'create_and_pair',
      version: ALEXA_HELP_VERSION,
      reply: `${createByVoiceAnswer()}\n\n${pairingAnswer()}`,
    };
  }
  if (asksValidity) return { topic: 'validity', version: ALEXA_HELP_VERSION, reply: validityAnswer(normalized) };
  if (asksApproval) return { topic: 'approval', version: ALEXA_HELP_VERSION, reply: approvalAnswer() };
  if (asksPairing) return { topic: 'pairing', version: ALEXA_HELP_VERSION, reply: pairingAnswer() };
  if (asksCreate) return { topic: 'create_by_voice', version: ALEXA_HELP_VERSION, reply: createByVoiceAnswer() };
  if (asksInvocation) {
    return {
      topic: 'invocation',
      version: ALEXA_HELP_VERSION,
      reply: 'Use o **nome de invocação exibido pela skill do seu ambiente**; ele pode variar entre dev e produção, então não assuma um nome universal. Depois de chamar a skill, peça para criar um pedido ou gerar o código de pareamento.',
    };
  }
  return null;
}

module.exports = { matchAlexaHelp, isAlexaInformationalQuestion, ALEXA_HELP_VERSION };
