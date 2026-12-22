/**
 * Parser/planner dinâmico de consultas de equipe (fase 3B dinâmica).
 *
 * Escopo conservador, somente leitura e determinístico, sobre o ÚNICO
 * dado de equipe que existe no backend: o cadastro de colaboradores
 * (coleção userProfiles: nome, papel e ativo), lido pelo executor
 * existente get_user_summary (executeUserSummary sem identificador),
 * que é restrito a administradores — a pré-checagem do handler espelha
 * exatamente esse gate.
 *
 * FORA DE ESCOPO (sem dado/fonte real — retornam null e seguem no
 * Gemini, nunca inventa resposta):
 * - escala, folga, férias, plantão e "quem trabalha sábado": NÃO existe
 *   modelo de escala/jornada no sistema (userProfiles não tem dias de
 *   trabalho nem folgas);
 * - desempenho/faturamento por colaborador (é a auditoria individual do
 *   get_user_summary com identificador — analítico, fica no Gemini);
 * - dados pessoais de alguém (e-mail/telefone de colaborador nomeado);
 * - qualquer escrita (convidar, desativar, promover): isso é FAQ
 *   (teamHelp) quando é pergunta de manual, e ação fora do Copiloto
 *   quando é comando.
 */

const { normalizeMessage } = require('./deterministicRoutes');
// Vocabulário de domínio compartilhado com a FAQ de equipe (teamHelp):
// as guardas das duas rotas leem as MESMAS listas (teamVocabulary).
const { TEAM_ANALYTICAL, TEAM_DOMAIN_NOUNS } = require('./teamVocabulary');
// Parsers das outras rotas determinísticas: usados SÓ para reconhecer
// que a conversa ganhou um contexto mais recente de outro domínio na
// reconstrução sem seed (ver parseTeamFollowUp). Nenhum deles importa
// este módulo — não há ciclo.
const { parseCatalogQuery } = require('./dynamicCatalogQueries');
const { parseCustomerQuery } = require('./dynamicCustomerQueries');
const { parseOrderQuery } = require('./dynamicOrderQueries');

// Análise, desempenho individual, comparação, síntese e remuneração:
// Gemini. É a camada analítica COMPARTILHADA (teamVocabulary) — a FAQ
// de equipe usa a mesma lista na guarda dela.
const GEMINI_ONLY = TEAM_ANALYTICAL;
// Escrita/comando sobre pessoas: nunca é consulta de lista. Só formas
// VERBAIS entram (desativar/desativa/desative...): o adjetivo de status
// (inativo, desativado) é vocabulário legítimo da consulta de lista e
// NÃO pode ser bloqueado aqui.
const MUTATION = /\b(convid\w*|cadastr\w*|adicion\w*|cria|criar|crie|desativ(?:ar|a|e|ou|ando)\b|reativ(?:ar|a|e|ou|ando)\b|inativ(?:ar|a|e|ou|ando)\b|bloque\w*|remov\w*|exclu\w*|apag\w*|delet\w*|promov\w*|rebaix\w*|demit\w*|contrat\w*|edita|editar|altera|alterar|atualiz\w*|muda|mudar)\b/;
// Intenção mista com outro domínio não é representável por esta
// consulta: os substantivos de domínio vêm da lista COMPARTILHADA
// (TEAM_DOMAIN_NOUNS, testada nas guardas abaixo — a mesma da FAQ);
// aqui ficam só as formas próprias desta rota. O remainder-check de
// parseTeamQuery continua sendo o cinturão final: qualquer sobra não
// representável também retorna null.
const MIXED_OPERATIONAL = /\b(resumo do dia|agenda de|e-?mails?)\b/;
// Sem modelo de escala/jornada no sistema: pergunta de folga/escala/dia
// de trabalho NÃO é respondida com o cadastro (seria inventar fonte).
const NO_SCHEDULE_DATA = /\b(folga\w*|folgando|escala\w*|plantao|plantoes|ferias|trabalha (no |aos? )?(sabado|domingo|segunda|terca|quarta|quinta|sexta)|trabalha de (sabado|domingo)|fim de semana|feriado|jornada|turno\w*|horario de trabalho)\b/;
// Dado pessoal de pessoa nomeada não é lista da equipe.
const PERSONAL_DATA = /\b(e-?mail|telefone|celular|whatsapp|cpf|endereco|salario)\b/;

const ROLE_LABELS = {
  admin: 'Administrador',
  funcionario: 'Equipe',
  user: 'Colaborador',
};
const PLAN_ROLES = new Set(['admin', 'funcionario', 'user']);
const PLAN_FILTERS = new Set(['all', 'active', 'inactive']);

function extractLimit(normalized, fallback = 10) {
  const match = normalized.match(/\b(?:top|primeir[oa]s?|mostra(?:r)?|lista(?:r)?|limite de|so|apenas)\s+(\d{1,3})\b/)
    || normalized.match(/\b(\d{1,3})\s+primeir[oa]s?\b/)
    || normalized.match(/\b(\d{1,3})\s+(?:colaboradores|membros|funcionarios|pessoas)\b/);
  if (!match) return fallback;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(value, 50);
}

// Substantivos de papel: viram filtro de papel, nunca "a equipe toda".
function roleFromWord(word) {
  if (/^(administrador|administradores|admin|admins)$/.test(word)) return 'admin';
  if (/^(funcionario|funcionarios)$/.test(word)) return 'funcionario';
  return null;
}

/**
 * Reconhece a consulta direta de lista da equipe. Retorna o plano ou
 * null. Conservador: exige gatilho explícito de lista/quantidade sobre
 * substantivo de equipe e NENHUMA sobra não representável na frase —
 * sobra significa que o usuário pediu algo além da lista (segue no
 * Gemini com a frase inteira).
 */
function parseTeamQuery(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 140) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized)
    || MIXED_OPERATIONAL.test(normalized) || TEAM_DOMAIN_NOUNS.test(normalized)
    || NO_SCHEDULE_DATA.test(normalized)
    || PERSONAL_DATA.test(normalized)) {
    return null;
  }

  let rest = normalized;
  let role = null;
  let matched = false;

  // Gatilho principal: "quem é/são a equipe|os colaboradores|...",
  // "lista/mostra a equipe", "quantas pessoas trabalham...".
  const trigger = rest.match(/\b(?:quem (?:e|eh|sao)|quais (?:sao|e)|lista(?:r)?|mostra(?:r)?|ver|veja|me (?:mostra|lista))\s+(?:a\s+|o\s+|as\s+|os\s+)?(?:\d{1,3}\s+primeir[oa]s?\s+)?(equipe|time|colaboradores?|membros?(?: da equipe)?|funcionarios?|administradores?|admins?|usuarios?)\b/)
    || rest.match(/\bquant[oa]s?\s+(pessoas|colaboradores?|funcionarios?|membros?)\b/)
    || rest.match(/\bquem trabalha (aqui|no atelie|na loja|com a gente|conosco)\b/)
    || rest.match(/\b(equipe|time) (da loja|do atelie|completa|atual)\b/);
  if (trigger) {
    matched = true;
    const noun = (trigger[1] || '').replace(/ da equipe$/, '');
    role = roleFromWord(noun);
    rest = rest.replace(trigger[0], ' ');
  }

  // "quem está/estão ativos/inativos (na equipe)?" — filtro de status
  // também é gatilho quando vem com substantivo de equipe ou pronome
  // de consulta na frase.
  const statusMatch = rest.match(/\b(ativos?|ativas?|inativos?|inativas?|desativados?|desativadas?)\b/);
  let filter = 'all';
  if (statusMatch) {
    filter = /^(inativ|desativ)/.test(statusMatch[1]) ? 'inactive' : 'active';
    rest = rest.replace(statusMatch[0], ' ');
    if (!matched && /\b(quem|quais|equipe|colaboradores?|membros?|funcionarios?)\b/.test(normalized)) {
      matched = true;
    }
  }

  // Papel mencionado fora do gatilho ("lista os administradores da
  // equipe"): só vira filtro se for palavra de papel isolada no resto.
  if (!role) {
    const roleWord = rest.match(/\b(administradores?|admins?|funcionarios?)\b/);
    if (roleWord) {
      role = roleFromWord(roleWord[1]);
      rest = rest.replace(roleWord[0], ' ');
    }
  }

  if (!matched) return null;

  // Sobra não representável = a frase pede mais que a lista: recusa.
  const remainder = rest
    .replace(/\b(quem|quais|e|sao|eh|esta|estao|ta|da|de|do|das|dos|a|o|as|os|no|na|nos|nas|em|por favor|hoje|agora|aqui|atelie|loja|completa|atual|todos|todas|lista|listar|mostra|mostrar|ver|veja|me|quant[oa]s?|pessoas|trabalham|trabalha|tem|temos|ha|existem|conosco|com a gente|equipe|time|colaboradores?|membros?|funcionarios?|administradores?|admins?|usuarios?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (remainder) return null;

  return {
    kind: 'team_list',
    filter,
    role,
    limit: extractLimit(normalized),
    offset: 0,
    labels: ['equipe'],
  };
}

/**
 * Formata a página da lista já filtrada/ordenada/cortada pelo handler.
 * Totais honestos: declara filtro, total do conjunto filtrado e
 * parcialidade da leitura quando o repositório atingiu o teto interno.
 */
function formatTeamList(members, plan, meta = {}) {
  const total = Number.isFinite(meta.total) ? meta.total : members.length;
  const offset = plan.offset || 0;
  const header = '👥 **Equipe do ateliê**';
  const filterParts = [];
  if (plan.role) filterParts.push(`papel: ${ROLE_LABELS[plan.role] || plan.role}`);
  if (plan.filter === 'active') filterParts.push('somente ativos');
  if (plan.filter === 'inactive') filterParts.push('somente inativos');
  const filterLine = filterParts.length ? `\nFiltro aplicado: ${filterParts.join(' · ')}.` : '';

  if (total === 0) {
    if (meta.isPartial) {
      return `${header}${filterLine}\n\nNão encontrei colaboradores nesse filtro **na parte lida** — a leitura atingiu o limite interno e foi truncada, então pode haver mais gente fora desta amostra.`;
    }
    return `${header}${filterLine}\n\nNenhum colaborador encontrado nesse filtro.`;
  }

  if (members.length === 0) {
    // Fatia vazia com total > 0 é paginação ALÉM DO FIM ("mostra mais"
    // repetido depois da última página): sem esta guarda, a faixa
    // exibida era impossível ("Mostrando 21–20 de 14"). A resposta
    // coerente é dizer que a lista acabou — mesma guarda das listas
    // da 3A (regressão revisor interno PR #377; achado P3 do revisor
    // interno, fase 3B).
    const partial = meta.isPartial
      ? '\n⚠️ A leitura de perfis atingiu o limite interno: pode haver mais colaboradores fora desta lista.'
      : '';
    return `${header}${filterLine}\nVocê já viu todos os ${total} colaborador(es) desta lista — não há mais colaboradores para mostrar.${partial}`;
  }

  const lines = members.map((member) => {
    const parts = [`• **${member.name || 'Colaborador'}**`];
    parts.push(ROLE_LABELS[member.role] || 'Colaborador');
    if (member.active === false) parts.push('inativo');
    return parts.join(' · ');
  });
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + members.length} de ${total} colaborador(es).`
    : `Encontrei ${total} colaborador(es); mostrando ${members.length}.`;
  const partial = meta.isPartial
    ? '\n⚠️ A leitura de perfis atingiu o limite interno: pode haver mais colaboradores fora desta lista.'
    : '';
  const more = meta.hasMore
    ? '\nDiga **“mostra mais”** para continuar.'
    : '';
  return `${header}${filterLine}\n${showing}${partial}\n\n${lines.join('\n')}${more}`;
}

// ---------------------------------------------------------------------------
// Referência estruturada (team_query): só modo/filtro/papel/paginação.
// NENHUM nome, e-mail ou uid de colaborador entra na referência.
// ---------------------------------------------------------------------------

function serializeTeamPlan(plan) {
  if (!plan || plan.kind !== 'team_list') return null;
  return {
    mode: 'team_list',
    filter: PLAN_FILTERS.has(plan.filter) ? plan.filter : 'all',
    role: PLAN_ROLES.has(plan.role) ? plan.role : null,
    limit: Math.min(Math.max(Number(plan.limit) || 10, 1), 50),
    offset: Math.min(Math.max(Number(plan.offset) || 0, 0), 5000),
  };
}

function teamPlanFromSerialized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.mode !== 'team_list') return null;
  return {
    kind: 'team_list',
    filter: PLAN_FILTERS.has(raw.filter) ? raw.filter : 'all',
    role: PLAN_ROLES.has(raw.role) ? raw.role : null,
    limit: Math.min(Math.max(Number(raw.limit) || 10, 1), 50),
    offset: Math.min(Math.max(Number(raw.offset) || 0, 0), 5000),
    labels: ['equipe'],
  };
}

// Troca de filtro/papel como follow-up precisa ser a mensagem INTEIRA
// (frase puramente referencial): "e os inativos?" troca; "e os
// inativos, quanto cada um faturou?" NÃO é follow-up — é consulta nova.
const FILTER_SWITCHES = [
  { pattern: /^(?:e )?(?:so )?(?:os |as )?(inativos?|inativas?|desativados?|desativadas?)$/, filter: 'inactive', role: undefined },
  { pattern: /^(?:e )?(?:so )?(?:os |as )?(ativos?|ativas?)$/, filter: 'active', role: undefined },
  { pattern: /^(?:e )?(?:todos|todas|a equipe toda|todo mundo)$/, filter: 'all', role: null },
  { pattern: /^(?:e )?(?:os |as )?(administradores|admins)$/, filter: undefined, role: 'admin' },
  { pattern: /^(?:e )?(?:os |as )?funcionarios$/, filter: undefined, role: 'funcionario' },
  { pattern: /^(?:e )?(?:os |as )?colaboradores$/, filter: undefined, role: 'user' },
];

function matchFilterSwitch(normalized) {
  for (const entry of FILTER_SWITCHES) {
    if (entry.pattern.test(normalized)) {
      return { filter: entry.filter, role: entry.role };
    }
  }
  return null;
}

function matchMore(normalized) {
  const isMore = /^(mostra|mostrar|ver|lista|listar)? ?(mais|outros|proximos|continuar|continua)( \d{1,3})?$/.test(normalized)
    || /^ver mais$/.test(normalized);
  if (!isMore) return null;
  const requested = normalized.match(/(\d{1,3})$/);
  return {
    requestedLimit: requested ? Math.min(Math.max(Number(requested[1]), 1), 50) : null,
  };
}

/**
 * Follow-ups sobre a última lista da equipe.
 * Com seed (referência validada): paginação e troca pura de
 * filtro/papel. Sem seed: reconstrói a consulta das mensagens do
 * usuário no histórico e aplica o mesmo modificador — a frase atual
 * precisa ser puramente referencial nos dois caminhos.
 */
function parseTeamFollowUp(message = '', history = [], seedPlan = null) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 60) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized)
    || MIXED_OPERATIONAL.test(normalized) || TEAM_DOMAIN_NOUNS.test(normalized)
    || NO_SCHEDULE_DATA.test(normalized)
    || PERSONAL_DATA.test(normalized)) {
    return null;
  }

  const applyModifier = (base) => {
    const more = matchMore(normalized);
    if (more) {
      return {
        ...base,
        limit: more.requestedLimit || base.limit || 10,
        offset: (base.offset || 0) + (base.limit || 10),
      };
    }
    const swap = matchFilterSwitch(normalized);
    if (swap) {
      return {
        ...base,
        filter: swap.filter !== undefined ? swap.filter : base.filter,
        role: swap.role !== undefined ? swap.role : base.role,
        offset: 0,
      };
    }
    return null;
  };

  if (seedPlan?.kind === 'team_list') {
    return applyModifier(seedPlan);
  }

  // Sem seed: só reconstrói se houver consulta de equipe parseável no
  // histórico do usuário E a frase atual for modificador puro. O
  // contexto mais recente da conversa manda, de forma simétrica às
  // outras rotas: a varredura acompanha a lista ativa da equipe
  // (consulta e follow-ups intermediários a movem) e uma consulta de
  // OUTRA rota depois dela aposenta o contexto da equipe — sem isso,
  // "mostra mais" após uma lista de insumos paginava a equipe antiga
  // (achado P3 do revisor interno, fase 3B).
  if (!Array.isArray(history)) history = [];
  let lastPlan = null;
  let superseded = false;
  for (const entry of history) {
    if (!entry || entry.role !== 'user' || typeof entry.text !== 'string') continue;
    const parsed = parseTeamQuery(entry.text);
    if (parsed) {
      lastPlan = parsed;
      superseded = false;
      continue;
    }
    if (lastPlan && !superseded) {
      // Follow-ups intermediários movem a lista ativa: a troca de
      // filtro/papel troca o recorte e o "mostra mais" avança a
      // página — sem acompanhar, o modificador final reconstruía a
      // consulta original, não a lista que o usuário estava vendo
      // (simetria com a reconstrução do catálogo).
      const entryNormalized = normalizeMessage(entry.text);
      const more = matchMore(entryNormalized);
      if (more) {
        lastPlan = {
          ...lastPlan,
          limit: more.requestedLimit || lastPlan.limit || 10,
          offset: (lastPlan.offset || 0) + (lastPlan.limit || 10),
        };
        continue;
      }
      const swap = matchFilterSwitch(entryNormalized);
      if (swap) {
        lastPlan = {
          ...lastPlan,
          filter: swap.filter !== undefined ? swap.filter : lastPlan.filter,
          role: swap.role !== undefined ? swap.role : lastPlan.role,
          offset: 0,
        };
        continue;
      }
    }
    if (isOtherRouteContext(entry.text)) superseded = true;
  }
  if (!lastPlan || superseded) return null;
  return applyModifier(lastPlan);
}

// Consulta determinística de OUTRA rota (catálogo, clientes ou
// pedidos) no histórico: marca que o contexto mais recente da
// conversa não é a equipe. Só o reconhecimento importa — o plano da
// outra rota é dela, e o follow-up dela é tratado no bloco dela.
function isOtherRouteContext(text) {
  return Boolean(
    parseCatalogQuery(text)
    || parseCustomerQuery(text)
    || parseOrderQuery(text),
  );
}

module.exports = {
  parseTeamQuery,
  parseTeamFollowUp,
  formatTeamList,
  serializeTeamPlan,
  teamPlanFromSerialized,
  ROLE_LABELS,
};
