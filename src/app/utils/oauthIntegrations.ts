import type { McpScopeInfo } from '../types';

/**
 * Helpers puros da página de autosserviço de integrações OAuth/MCP
 * (spec: specs/features/mcp-oauth-self-service-integrations/spec.md).
 * Mantidos fora do componente para serem testáveis no padrão Vitest (node)
 * do repositório, sem Testing Library.
 */

/** Teto de clientes manuais ativos por usuário (RF-8, decisão do Caio). */
export const MAX_ACTIVE_MANUAL_OAUTH_CLIENTS = 5;

/** Presets de ferramentas conhecidas (RF-3): nome e redirect pré-preenchidos. */
export const OAUTH_CLIENT_PRESETS = [
  {
    id: 'Muse',
    label: 'Muse',
    clientName: 'Muse',
    redirectUri: 'https://agent.meta.ai/api/hatch/oauth/callback',
    instruction:
      'Na tela de conexão do Muse, cole este ID no campo Client ID (identificador do cliente) e conclua a autorização com sua conta do Luisices.',
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    clientName: 'ChatGPT',
    redirectUri: 'https://chatgpt.com/aip/g-mcp/oauth/callback',
    instruction:
      'Na configuração do conector/assistente no ChatGPT, cole este ID no campo Client ID e conclua a autorização com sua conta do Luisices.',
  },
] as const;

export type OAuthClientPresetId = (typeof OAUTH_CLIENT_PRESETS)[number]['id'];

/**
 * Escopos sensíveis (spec, seção Segurança): destacados na tela e nunca
 * pré-selecionados, mesmo sendo de leitura — exigem opt-in explícito.
 */
export const SENSITIVE_MCP_SCOPE_IDS: ReadonlySet<string> = new Set([
  'financial:read',
  'team:read',
]);

/**
 * `status.availableScopes` não traz flag de "concedível" e, para não-admin,
 * o backend omite os escopos `requiresAdmin` da lista. Para cumprir o RF-6
 * (escopo não concedível aparece desabilitado com explicação, nunca apenas
 * oculto), os dois escopos sensíveis conhecidos são exibidos a partir desta
 * constante quando ausentes em `availableScopes`. Rótulos/descrições espelham
 * `functions/mcp/constants.js` (MCP_SCOPES); se o backend passar a incluí-los
 * para todos os perfis, esta constante deixa de ser usada.
 */
export const KNOWN_SENSITIVE_MCP_SCOPES: McpScopeInfo[] = [
  {
    id: 'financial:read',
    label: 'Relatórios Financeiros & DRE',
    description: 'Acesso a faturamento realizado, ticket médio e valores a receber.',
    module: 'Financeiro (Sensível)',
    requiresAdmin: true,
    defaultGranted: false,
  },
  {
    id: 'team:read',
    label: 'Auditoria & Desempenho da Equipe',
    description: 'Permite auditar pedidos e produtividade de outros colaboradores.',
    module: 'Equipe (Sensível)',
    requiresAdmin: true,
    defaultGranted: false,
  },
];

/**
 * Escopos de consulta que não terminam em `:read`: apenas calculam/preparam
 * conteúdo, sem gravar nada no sistema. Entram no padrão somente leitura (RF-5).
 */
const READ_ONLY_EQUIVALENT_SCOPE_IDS: ReadonlySet<string> = new Set([
  'pricing:estimate',
  'whatsapp:compose',
]);

export function isReadOnlyMcpScope(scopeId: string): boolean {
  return scopeId.endsWith(':read') || READ_ONLY_EQUIVALENT_SCOPE_IDS.has(scopeId);
}

/**
 * Valida o redirect URI espelhando a regra do backend
 * (`validRedirectUri` em functions/mcp/oauth.js): HTTPS obrigatório, HTTP
 * somente em loopback com porta, sem credenciais, sem fragmento, até 2048
 * caracteres e serialização canônica (`uri.href === value`). Retorna a
 * mensagem de erro para o formulário, ou `null` quando válido. A validação
 * definitiva continua sendo a do backend (RF-4/RF-6).
 */
export function validateOAuthRedirectUri(value: string): string | null {
  if (!value) {
    return 'Informe o endereço de retorno (redirect URI) da ferramenta.';
  }
  if (value.length > 2048) {
    return 'O endereço de retorno é longo demais (máximo de 2048 caracteres).';
  }
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    return 'Endereço de retorno inválido. Cole a URL completa fornecida pela ferramenta, começando com https://.';
  }
  if (uri.username || uri.password || /^(?:https?):\/\/[^/?#]*@/i.test(value)) {
    return 'O endereço de retorno não pode conter usuário ou senha embutidos.';
  }
  if (uri.hash || value.includes('#')) {
    return 'O endereço de retorno não pode conter fragmento (trecho depois de #).';
  }
  if (uri.href !== value) {
    return 'Confira o endereço de retorno: ele precisa estar exatamente como a ferramenta fornece, sem espaços e com o caminho completo (ex.: https://ferramenta.exemplo/oauth/callback).';
  }
  if (uri.protocol === 'https:') {
    return null;
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname);
  if (uri.protocol === 'http:' && isLoopback && uri.port) {
    return null;
  }
  return 'O endereço de retorno precisa usar HTTPS (HTTP só é aceito em localhost, com porta, para testes locais).';
}
