/**
 * Atalhos determinísticos do Copiloto (fase 2).
 *
 * Roteamento conservador: só casa a mensagem inteira, normalizada, contra
 * consultas de leitura inequívocas já suportadas pelas ferramentas atuais.
 * Qualquer ambiguidade, análise aberta, escrita, cliente específico ou
 * múltiplas intenções retorna null e cai no fluxo Gemini existente.
 */

function normalizeMessage(message = '') {
  return String(message)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // Emoji e símbolos (chips de sugestão, texto colado) não fazem parte da
    // intenção: sem removê-los, "🎙️ Como criar..." nunca casa os padrões
    // ancorados no início da frase. Separadores numéricos de mês
    // ("2026-09", "09/2026") são preservados: a análise financeira depende
    // deles para reconhecer meses explícitos.
    .replace(/[^\p{L}\p{N}\s\-/]+/gu, ' ')
    .replace(/(?<!\d)[\-/]+|[\-/]+(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BRIEFING_PATTERNS = [
  /^(me )?(mostra|mostrar|quero|ver)? ?(o )?(resumo|briefing) do dia( prazos e producao)?$/,
  /^(me )?(mostra|mostrar|quero|ver)? ?(o )?resumo de hoje$/,
  /^(me )?(mostra|mostrar|quero|ver)? ?(a )?agenda (de hoje|do dia)$/,
  /^como esta (o|meu) dia( hoje)?$/,
  /^raio x do dia$/,
  // Formas naturais curtas: "resumo" seco é o resumo do dia (financeiro
  // exige a palavra "financeiro", então não há ambiguidade de escopo).
  /^(meu )?resumo$/,
  /^como esta hoje$/,
];

const FINANCIAL_TODAY_PATTERNS = [
  /^(me )?(mostra|mostrar|quero|ver)? ?(o )?resumo financeiro( de)? hoje$/,
  /^como esta meu financeiro hoje$/,
  /^financeiro de hoje$/,
];

const FINANCIAL_MONTH_PATTERNS = [
  /^(me )?(mostra|mostrar|quero|ver)? ?(o )?resumo financeiro( do mes| deste mes| mensal)?$/,
  /^como esta meu financeiro( do mes| deste mes)?$/,
  /^financeiro do mes$/,
];

const DELIVERY_PATTERNS = [
  /^(quais |lista |listar |me mostra |mostra )?(as )?(entregas|pedidos) (de |para )?(hoje|amanha)$/,
  /^o que tenho para entregar (hoje|amanha)$/,
  /^quais pedidos tenho para entregar (hoje|amanha)$/,
];

/**
 * Retorna { name, args } da ferramenta existente ou null.
 * Para entregas, args.deliveryDayOffset é 0 (hoje) ou 1 (amanhã); o handler
 * converte para a data de negócio e chama query_orders_view com start/end.
 */
function matchDeterministicRoute(message = '', { allowFinancial = true } = {}) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 80) return null;

  if (BRIEFING_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { name: 'daily_briefing', args: {} };
  }
  // Com histórico, o financeiro pode depender do período/escopo da conversa;
  // briefing e entregas são frase inteira ancorada e não dependem dela.
  if (allowFinancial && FINANCIAL_TODAY_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { name: 'get_financial_summary', args: { period: 'today' } };
  }
  if (allowFinancial && FINANCIAL_MONTH_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { name: 'get_financial_summary', args: { period: 'month' } };
  }
  for (const pattern of DELIVERY_PATTERNS) {
    const match = normalized.match(pattern);
    if (match) {
      const day = match[match.length - 1];
      return {
        name: 'query_orders_view',
        args: { deliveryDayOffset: day === 'amanha' ? 1 : 0 },
      };
    }
  }
  return null;
}

module.exports = { matchDeterministicRoute, normalizeMessage };
