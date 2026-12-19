/**
 * Chips de sugestão do Copiloto.
 *
 * Label é o que o usuário vê (com emoji); prompt é o texto enviado, sem
 * emoji e alinhado aos matchers determinísticos do backend. Enviar o label
 * cru já quebrou a FAQ da Alexa: "🎙️ Como criar..." não casa padrão
 * ancorado no início da frase e caía no Gemini.
 *
 * `route` declara o contrato chip↔matcher: 'daily_briefing', 'alexa_help' e 'store_help'
 * devem cair em rota determinística conhecida; 'free' é pergunta livre
 * intencional que depende do modelo.
 */
export interface CopilotSuggestion {
  label: string;
  prompt: string;
  route: 'daily_briefing' | 'alexa_help' | 'store_help' | 'free';
}

export const COPILOT_SUGGESTIONS: CopilotSuggestion[] = [
  { label: '📋 Resumo do Dia (Prazos e produção)', prompt: 'Resumo do dia', route: 'daily_briefing' },
  { label: '🎙️ Como criar pedidos e vincular minha voz pela Alexa?', prompt: 'Como criar pedidos e vincular minha voz pela Alexa?', route: 'alexa_help' },
  { label: '📸 Como publicar produtos em lote por fotos na lojinha?', prompt: 'Como publicar produtos em lote por fotos na lojinha?', route: 'store_help' },
  { label: '👥 Quais pedidos estão atribuídos à minha equipe?', prompt: 'Quais pedidos estão atribuídos à minha equipe?', route: 'free' },
  { label: '💬 Gerar mensagem de cobrança amigável para cliente', prompt: 'Gerar mensagem de cobrança amigável para cliente', route: 'free' },
  { label: '💰 Quanto cobrar por 30 camisetas pretas silk 1 cor?', prompt: 'Quanto cobrar por 30 camisetas pretas silk 1 cor?', route: 'free' },
  { label: '🖼️ Buscar fotos e modelos de camisetas na nossa galeria', prompt: 'Buscar fotos e modelos de camisetas na nossa galeria', route: 'free' },
  { label: '⚠️ Quais pedidos correm risco de atraso?', prompt: 'Quais pedidos correm risco de atraso?', route: 'free' },
];

/** Atalhos que respondem sem modelo, exibidos também após um erro. */
export const COPILOT_DETERMINISTIC_SUGGESTIONS = COPILOT_SUGGESTIONS.filter(
  (suggestion) => suggestion.route !== 'free',
);
