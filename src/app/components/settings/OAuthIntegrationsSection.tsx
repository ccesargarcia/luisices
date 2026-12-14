import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Checkbox } from '../ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogBody,
} from '../ui/dialog';
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  KeyRound,
  Link2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { firebaseMcpService } from '../../../services/firebaseMcpService';
import {
  McpOAuthClient,
  McpScopeInfo,
  McpSettingsStatus,
} from '../../types';
import { useAuth } from '../../../contexts/AuthContext';
import {
  KNOWN_SENSITIVE_MCP_SCOPES,
  MAX_ACTIVE_MANUAL_OAUTH_CLIENTS,
  OAUTH_CLIENT_PRESETS,
  OAuthClientPresetId,
  SENSITIVE_MCP_SCOPE_IDS,
  isReadOnlyMcpScope,
  validateOAuthRedirectUri,
} from '../../utils/oauthIntegrations';

/**
 * Autosserviço de integrações OAuth/MCP (spec
 * mcp-oauth-self-service-integrations): subseção "Integrações" dentro da
 * seção MCP de Configurações, sem rota nova (RF-1). Montada por
 * McpSettingsSection, que já busca o status e passa via props; a lista de
 * clientes é buscada aqui para continuar acessível mesmo se o status falhar.
 *
 * Escopos concedíveis: `status.availableScopes` não traz essa flag. A
 * derivação segue o padrão do modal de chaves de McpSettingsSection: o
 * membro atual em `status.teamMembers` traz `mcpScopes` já resolvido pelo
 * backend (getEffectiveUserScopes: permissions.mcpScopes,
 * moduleAllowsMcpScope e requiresAdmin), então concedível =
 * `mcpScopes` contém o escopo e, para `requiresAdmin`, o perfil é admin.
 * Para não-admin o backend omite os escopos `requiresAdmin` de
 * `availableScopes`; os sensíveis conhecidos são acrescentados desabilitados
 * com explicação (RF-6) a partir de KNOWN_SENSITIVE_MCP_SCOPES. A validação
 * definitiva é sempre do backend.
 */

interface OAuthIntegrationsSectionProps {
  isAdmin: boolean;
  status: McpSettingsStatus | null;
}

type PresetSelection = OAuthClientPresetId | 'custom';

function formatClientDate(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === 0 || value === '') return null;
  const ms = typeof value === 'number'
    ? (value < 1e12 ? value * 1000 : value)
    : Date.parse(value);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(ms));
}

export function OAuthIntegrationsSection({ isAdmin, status }: OAuthIntegrationsSectionProps) {
  const { userProfile } = useAuth();
  // Mesma regra da seção MCP: funcionário com acesso MCP também usa (RF-atores).
  const hasMcpPermission = isAdmin || userProfile?.permissions?.mcpAccess !== false;

  // Lista de clientes do usuário
  const [clients, setClients] = useState<McpOAuthClient[]>([]);
  const [loadingClients, setLoadingClients] = useState(hasMcpPermission);
  const [clientsError, setClientsError] = useState<string | null>(null);

  // Formulário de geração
  const [preset, setPreset] = useState<PresetSelection>('Muse');
  const [customName, setCustomName] = useState('');
  const [customRedirectUri, setCustomRedirectUri] = useState('');
  const [redirectTouched, setRedirectTouched] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Cliente recém-gerado
  const [createdClient, setCreatedClient] = useState<McpOAuthClient | null>(null);
  const [createdInstruction, setCreatedInstruction] = useState('');
  const [copiedClientId, setCopiedClientId] = useState(false);

  // Desativação (irreversível, RF-10/RF-11)
  const [clientToDisable, setClientToDisable] = useState<McpOAuthClient | null>(null);
  const [disabling, setDisabling] = useState(false);

  const fetchClients = useCallback(async () => {
    if (!hasMcpPermission) {
      setLoadingClients(false);
      return;
    }
    setLoadingClients(true);
    try {
      const res = await firebaseMcpService.listOAuthClients();
      setClients(res.clients || []);
      setClientsError(null);
    } catch (err: any) {
      setClientsError(err?.message || 'Não foi possível carregar suas integrações agora.');
    } finally {
      setLoadingClients(false);
    }
  }, [hasMcpPermission]);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  // ─── Escopos: concedíveis, agrupamento e padrão somente leitura ──────────
  const currentMember = useMemo(() => {
    if (!status) return undefined;
    return (
      status.teamMembers.find((member) => member.uid === userProfile?.uid) ||
      (status.teamMembers.length === 1 ? status.teamMembers[0] : undefined)
    );
  }, [status, userProfile?.uid]);

  const grantableScopeIds = useMemo(
    () => (currentMember?.mcpScopes ? new Set(currentMember.mcpScopes) : null),
    [currentMember]
  );

  const displayScopes = useMemo<McpScopeInfo[]>(() => {
    const available = status?.availableScopes || [];
    const missingSensitive = KNOWN_SENSITIVE_MCP_SCOPES.filter(
      (scope) => !available.some((availableScope) => availableScope.id === scope.id)
    );
    return [...available, ...missingSensitive];
  }, [status]);

  const isGrantable = useCallback(
    (scope: McpScopeInfo): boolean => {
      if (scope.requiresAdmin && !isAdmin) return false;
      if (grantableScopeIds) return grantableScopeIds.has(scope.id);
      // Sem o membro atual no status: admin concede tudo; para os demais,
      // nada é pré-liberado na tela (o backend continua sendo a autoridade).
      return isAdmin;
    },
    [grantableScopeIds, isAdmin]
  );

  const notGrantableReason = useCallback(
    (scope: McpScopeInfo): string => {
      if (scope.requiresAdmin && !isAdmin) {
        return 'Somente administradores podem conceder este escopo.';
      }
      if (!grantableScopeIds && !isAdmin) {
        return 'Não foi possível confirmar as permissões do seu perfil agora.';
      }
      return 'Fora do permissionamento do seu perfil. Peça a liberação a um administrador.';
    },
    [grantableScopeIds, isAdmin]
  );

  const groupedScopes = useMemo(
    () =>
      displayScopes.reduce<Record<string, McpScopeInfo[]>>((acc, scope) => {
        acc[scope.module] = acc[scope.module] || [];
        acc[scope.module].push(scope);
        return acc;
      }, {}),
    [displayScopes]
  );

  // Padrão somente leitura (RF-5), uma única vez quando o status chega:
  // escopos de leitura/consulta concedíveis, escrita desmarcada e sensíveis
  // (financial:read/team:read) fora do padrão, exigindo opt-in explícito.
  const scopesInitialized = useRef(false);
  useEffect(() => {
    if (!status || scopesInitialized.current) return;
    scopesInitialized.current = true;
    setSelectedScopes(
      displayScopes
        .filter(
          (scope) =>
            isGrantable(scope) &&
            isReadOnlyMcpScope(scope.id) &&
            !SENSITIVE_MCP_SCOPE_IDS.has(scope.id)
        )
        .map((scope) => scope.id)
    );
  }, [status, displayScopes, isGrantable]);

  // Se o permissionamento mudar com a tela aberta, remove da seleção o que
  // o perfil não pode mais conceder.
  useEffect(() => {
    if (!status || !scopesInitialized.current) return;
    setSelectedScopes((prev) =>
      prev.filter((scopeId) => {
        const scope = displayScopes.find((candidate) => candidate.id === scopeId);
        return scope ? isGrantable(scope) : false;
      })
    );
  }, [status, displayScopes, isGrantable]);

  const selectedScopeInfos = useMemo(
    () => displayScopes.filter((scope) => selectedScopes.includes(scope.id)),
    [displayScopes, selectedScopes]
  );
  const selectedReadScopes = selectedScopeInfos.filter((scope) => isReadOnlyMcpScope(scope.id));
  const selectedWriteScopes = selectedScopeInfos.filter((scope) => !isReadOnlyMcpScope(scope.id));
  const selectedSensitiveScopes = selectedScopeInfos.filter((scope) =>
    SENSITIVE_MCP_SCOPE_IDS.has(scope.id)
  );

  const activeManualCount = clients.filter(
    (client) => client.origin === 'manual' && client.state === 'active'
  ).length;
  const atManualLimit = activeManualCount >= MAX_ACTIVE_MANUAL_OAUTH_CLIENTS;

  if (!hasMcpPermission) {
    return null;
  }

  const selectedPreset = OAUTH_CLIENT_PRESETS.find((candidate) => candidate.id === preset);
  const clientName = selectedPreset ? selectedPreset.clientName : customName.trim();
  const redirectUri = selectedPreset ? selectedPreset.redirectUri : customRedirectUri.trim();
  const redirectError = redirectTouched ? validateOAuthRedirectUri(redirectUri) : null;

  const handleToggleScope = (scope: McpScopeInfo) => {
    if (!isGrantable(scope)) return;
    setSelectedScopes((prev) =>
      prev.includes(scope.id) ? prev.filter((id) => id !== scope.id) : [...prev, scope.id]
    );
  };

  const handleCreateClient = async () => {
    setFormError(null);
    if (!clientName) {
      setFormError('Informe o nome da ferramenta (até 120 caracteres).');
      return;
    }
    if (clientName.length > 120) {
      setFormError('O nome da ferramenta deve ter até 120 caracteres.');
      return;
    }
    const redirectValidationError = validateOAuthRedirectUri(redirectUri);
    if (redirectValidationError) {
      setRedirectTouched(true);
      setFormError(redirectValidationError);
      return;
    }
    if (selectedScopes.length === 0) {
      setFormError('Selecione pelo menos um escopo para a ferramenta.');
      return;
    }

    setCreating(true);
    try {
      const res = await firebaseMcpService.createOAuthClient({
        clientName,
        redirectUri,
        scopes: selectedScopes,
      });
      setCreatedClient(res.client);
      setCreatedInstruction(
        selectedPreset
          ? selectedPreset.instruction
          : 'Cole este ID no campo Client ID (identificador do cliente) da ferramenta e conclua a autorização com sua conta do Luisices.'
      );
      setCopiedClientId(false);
      toast.success('Cliente de integração gerado com sucesso!');
      await fetchClients();
    } catch (err: any) {
      const message = err?.message || 'Erro ao gerar o cliente de integração.';
      // Teto de clientes manuais ativos (RF-8): orienta desativar um antigo.
      if (/limite|teto|máximo|maximo|5 clientes/i.test(message)) {
        setFormError(
          `${message} Para gerar outro, desative um cliente manual antigo na lista abaixo (a desativação é irreversível).`
        );
      } else {
        setFormError(message);
      }
      // A lista pode estar desatualizada em relação ao teto; sincroniza.
      fetchClients();
    } finally {
      setCreating(false);
    }
  };

  const handleCopyClientId = async () => {
    if (!createdClient) return;
    try {
      await navigator.clipboard.writeText(createdClient.clientId);
      setCopiedClientId(true);
      setTimeout(() => setCopiedClientId(false), 2000);
      toast.success('Client ID copiado para a área de transferência!');
    } catch {
      toast.error('Não foi possível copiar. Selecione o ID e copie manualmente.');
    }
  };

  const handleDisableClient = async () => {
    if (!clientToDisable) return;
    setDisabling(true);
    try {
      await firebaseMcpService.disableOAuthClient(clientToDisable.clientId);
      toast.success(`Integração "${clientToDisable.clientName}" desativada.`);
      setClientToDisable(null);
      await fetchClients();
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao desativar a integração.');
    } finally {
      setDisabling(false);
    }
  };

  const scopeLabel = (scopeId: string): string =>
    displayScopes.find((scope) => scope.id === scopeId)?.label || scopeId;

  return (
    <Card className="luisices-glass border-primary/20 shadow-sm">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Link2 className="size-5 text-primary" />
          <CardTitle className="text-lg font-semibold tracking-tight">Integrações</CardTitle>
        </div>
        <CardDescription>
          Ferramentas modernas se conectam sozinhas (conexão automática, recomendada): basta
          informar o endereço do Luisices e autorizar com sua conta. Gere um{' '}
          <code className="font-mono text-[11px]">client_id</code> manual apenas para ferramentas
          que pedem esse ID colado na configuração.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* ─── GERAR CLIENTE MANUAL ─────────────────────────────────────── */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">Gerar client_id manual</h4>
            <span className="text-[11px] text-muted-foreground">
              {activeManualCount} de {MAX_ACTIVE_MANUAL_OAUTH_CLIENTS} clientes manuais ativos
            </span>
          </div>

          {atManualLimit && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p>
                Você atingiu o limite de {MAX_ACTIVE_MANUAL_OAUTH_CLIENTS} clientes manuais ativos.
                Para gerar outro, desative um cliente antigo na lista abaixo — a desativação é
                irreversível e a ferramenta desativada perde o acesso imediatamente.
              </p>
            </div>
          )}

          {/* Presets (RF-3) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {OAUTH_CLIENT_PRESETS.map((candidate) => (
              <Button
                key={candidate.id}
                type="button"
                variant={preset === candidate.id ? 'default' : 'outline'}
                size="sm"
                onClick={() => {
                  setPreset(candidate.id);
                  setRedirectTouched(false);
                  setFormError(null);
                }}
                className="justify-start gap-1.5"
              >
                {preset === candidate.id && <Check className="size-3.5" />}
                {candidate.label}
              </Button>
            ))}
            <Button
              type="button"
              variant={preset === 'custom' ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setPreset('custom');
                setRedirectTouched(false);
                setFormError(null);
              }}
              className="justify-start gap-1.5"
            >
              {preset === 'custom' && <Check className="size-3.5" />}
              Outra ferramenta
            </Button>
          </div>

          {selectedPreset ? (
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Endereço de retorno (redirect URI)
              </Label>
              <p className="p-2.5 rounded-lg border border-border/70 bg-muted/20 text-xs font-mono break-all">
                {selectedPreset.redirectUri}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Pré-preenchido para o {selectedPreset.label}; não precisa alterar.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label
                  htmlFor="oauth-client-name"
                  className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                >
                  Nome da ferramenta
                </Label>
                <Input
                  id="oauth-client-name"
                  className="luisices-glass-input"
                  placeholder="Ex.: Minha ferramenta de IA"
                  value={customName}
                  maxLength={120}
                  onChange={(e) => setCustomName(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground text-right">
                  {customName.length}/120
                </p>
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor="oauth-redirect-uri"
                  className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                >
                  Endereço de retorno (redirect URI)
                </Label>
                <Input
                  id="oauth-redirect-uri"
                  className="luisices-glass-input font-mono text-xs"
                  placeholder="https://ferramenta.exemplo/oauth/callback"
                  value={customRedirectUri}
                  onChange={(e) => setCustomRedirectUri(e.target.value)}
                  onBlur={() => setRedirectTouched(true)}
                />
                {redirectError && <p className="text-xs text-destructive">{redirectError}</p>}
              </div>
              {/* Aviso de redirect manual/fora de preset (spec, Segurança) */}
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-400">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <p>
                  Redirect informado manualmente: confira se esse endereço pertence mesmo à
                  ferramenta que você quer conectar. É para ele que o Luisices enviará o código de
                  autorização depois que você aprovar o acesso.
                </p>
              </div>
            </div>
          )}

          {/* Escopos (RF-5/RF-6) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                O que a ferramenta poderá acessar (escopos)
              </Label>
              <span className="text-[11px] text-muted-foreground">
                {selectedScopes.length} selecionados
              </span>
            </div>

            {!status ? (
              <p className="p-3 rounded-xl border border-border/70 bg-muted/15 text-xs text-muted-foreground">
                Permissões do seu perfil indisponíveis no momento; gerar um novo client_id fica
                bloqueado até elas carregarem. Você ainda pode ver e desativar suas integrações
                na lista abaixo.
              </p>
            ) : (
              <div className="max-h-80 overflow-y-auto space-y-3 p-3 rounded-xl border border-border/70 bg-muted/15 custom-scrollbar">
                {Object.entries(groupedScopes).map(([moduleName, scopes]) => (
                  <div key={moduleName} className="space-y-2">
                    <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                      {moduleName}
                    </span>
                    <div className="space-y-2">
                      {scopes.map((scope) => {
                        const grantable = isGrantable(scope);
                        const sensitive = SENSITIVE_MCP_SCOPE_IDS.has(scope.id);
                        const checked = selectedScopes.includes(scope.id);
                        return (
                          <div
                            key={scope.id}
                            className={`flex items-start gap-2.5 p-2 rounded-lg transition-colors ${
                              !grantable
                                ? 'opacity-50 cursor-not-allowed bg-muted/20'
                                : sensitive
                                  ? 'border border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/10'
                                  : 'hover:bg-muted/40'
                            }`}
                          >
                            <Checkbox
                              checked={checked}
                              disabled={!grantable}
                              onCheckedChange={() => handleToggleScope(scope)}
                              className="mt-0.5"
                              aria-label={scope.label}
                            />
                            <div className="space-y-0.5 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-medium text-foreground">
                                  {scope.label}
                                </span>
                                <code className="font-mono text-[10px] text-muted-foreground">
                                  {scope.id}
                                </code>
                                {sensitive && (
                                  <Badge
                                    variant="outline"
                                    className="text-[9px] py-0 text-amber-600 dark:text-amber-400 border-amber-500/50 bg-amber-500/10"
                                  >
                                    <AlertTriangle className="size-2.5 mr-0.5" />
                                    Sensível
                                  </Badge>
                                )}
                                {scope.requiresAdmin && (
                                  <Badge
                                    variant="outline"
                                    className="text-[9px] py-0 text-amber-500 border-amber-500/40"
                                  >
                                    <Lock className="size-2.5 mr-0.5" />
                                    Admin
                                  </Badge>
                                )}
                              </div>
                              <p className="text-[11px] text-muted-foreground leading-tight">
                                {scope.description}
                              </p>
                              {!grantable && (
                                <p className="text-[11px] text-muted-foreground leading-tight">
                                  {notGrantableReason(scope)}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Resumo em linguagem simples (spec, Segurança) */}
          {status && (
            <div className="p-3 rounded-xl border border-primary/20 bg-primary/5 space-y-1.5 text-xs">
              <p className="font-semibold text-foreground">Resumo do acesso</p>
              {selectedScopeInfos.length === 0 ? (
                <p className="text-muted-foreground">
                  Selecione pelo menos um escopo para gerar o cliente.
                </p>
              ) : (
                <>
                  {selectedReadScopes.length > 0 && (
                    <p className="text-muted-foreground">
                      A ferramenta poderá <strong className="text-foreground">consultar</strong>:{' '}
                      {selectedReadScopes.map((scope) => scope.label).join('; ')}.
                    </p>
                  )}
                  {selectedWriteScopes.length > 0 ? (
                    <p className="text-muted-foreground">
                      Também poderá <strong className="text-foreground">criar e alterar</strong>:{' '}
                      {selectedWriteScopes.map((scope) => scope.label).join('; ')}.
                    </p>
                  ) : (
                    <p className="text-muted-foreground">
                      Somente leitura: não poderá criar, editar nem excluir nada.
                    </p>
                  )}
                  {selectedSensitiveScopes.length > 0 && (
                    <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                      Inclui escopo sensível (
                      {selectedSensitiveScopes.map((scope) => scope.label).join('; ')}): confira se
                      a ferramenta realmente precisa disso.
                    </p>
                  )}
                  <p className="text-muted-foreground">
                    O ID sozinho não concede acesso: a ferramenta ainda precisará da sua
                    autorização na tela de consentimento.
                  </p>
                </>
              )}
            </div>
          )}

          {formError && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-xs text-destructive">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p>{formError}</p>
            </div>
          )}

          <Button
            onClick={handleCreateClient}
            disabled={creating || !status || atManualLimit || selectedScopes.length === 0}
            className="gap-1.5 shadow-sm"
          >
            {creating ? (
              <>
                <RefreshCw className="size-3.5 animate-spin" />
                Gerando…
              </>
            ) : (
              <>
                <KeyRound className="size-3.5" />
                Gerar client_id
              </>
            )}
          </Button>

          {/* Cliente gerado (RF-7): sem segredo para exibir */}
          {createdClient && (
            <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400" />
                  {createdClient.clientName} — client_id gerado
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setCreatedClient(null)}
                  className="text-xs"
                >
                  Fechar
                </Button>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg bg-background/80 border border-border/80 font-mono text-xs break-all">
                <span className="flex-1 select-all">{createdClient.clientId}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCopyClientId}
                  className="shrink-0 gap-1.5"
                >
                  {copiedClientId ? (
                    <Check className="size-4 text-emerald-500" />
                  ) : (
                    <Copy className="size-4" />
                  )}
                  {copiedClientId ? 'Copiado' : 'Copiar'}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {createdInstruction} Não há segredo (client secret): se a ferramenta pedir, deixe o
                campo vazio.
              </p>
            </div>
          )}
        </div>

        {/* ─── LISTA DE CLIENTES DO USUÁRIO (RF-9) ──────────────────────── */}
        <div className="space-y-3 border-t border-border/60 pt-5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">Suas integrações</h4>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchClients}
              disabled={loadingClients}
              className="gap-1.5 text-xs"
            >
              <RefreshCw className={`size-3.5 ${loadingClients ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
          </div>

          {loadingClients && clients.length === 0 ? (
            <p className="text-xs text-muted-foreground">Carregando suas integrações…</p>
          ) : clientsError ? (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div className="space-y-2">
                <p>{clientsError}</p>
                <Button variant="outline" size="sm" onClick={fetchClients} className="text-xs">
                  Tentar novamente
                </Button>
              </div>
            </div>
          ) : clients.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nenhuma integração ainda. Clientes gerados manualmente aparecem aqui, e ferramentas
              conectadas automaticamente passam a aparecer depois da primeira autorização.
            </p>
          ) : (
            <div className="space-y-2">
              {clients.map((client) => {
                const createdAt = formatClientDate(client.createdAt);
                const expiresAt = formatClientDate(client.expiresAt);
                return (
                  <div
                    key={client.clientId}
                    className="p-3.5 rounded-xl border border-border/70 bg-card/40 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-foreground">
                            {client.clientName}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {client.origin === 'manual' ? 'Manual' : 'Automático (dinâmico)'}
                          </Badge>
                          {client.state === 'active' && (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                            >
                              Ativo
                            </Badge>
                          )}
                          {client.state === 'disabled' && (
                            <Badge variant="outline" className="text-[10px] text-muted-foreground">
                              Desativado
                            </Badge>
                          )}
                          {client.state === 'expired' && (
                            <Badge
                              variant="outline"
                              className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10"
                            >
                              Expirado
                            </Badge>
                          )}
                        </div>
                        <p className="font-mono text-[11px] text-muted-foreground break-all">
                          {client.clientId}
                        </p>
                      </div>
                      {client.state === 'active' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setClientToDisable(client)}
                          className="shrink-0 gap-1.5 text-xs text-destructive hover:text-destructive"
                        >
                          <Ban className="size-3.5" />
                          Desativar
                        </Button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {client.scopes.length === 0 ? (
                        <span className="text-[11px] text-muted-foreground">
                          Sem escopos registrados
                        </span>
                      ) : (
                        client.scopes.map((scopeId) => (
                          <Badge
                            key={scopeId}
                            variant="outline"
                            className={`text-[10px] ${
                              SENSITIVE_MCP_SCOPE_IDS.has(scopeId)
                                ? 'text-amber-600 dark:text-amber-400 border-amber-500/50 bg-amber-500/10'
                                : ''
                            }`}
                            title={scopeId}
                          >
                            {scopeLabel(scopeId)}
                          </Badge>
                        ))
                      )}
                    </div>

                    <div className="space-y-0.5 text-[11px] text-muted-foreground">
                      {client.redirectUris.map((uri) => (
                        <p key={uri} className="font-mono break-all">
                          {uri}
                        </p>
                      ))}
                      <p>
                        {createdAt ? `Criado em ${createdAt}` : 'Data de criação indisponível'}
                        {expiresAt && client.state === 'active'
                          ? ` · expira em ${expiresAt} se não for usado`
                          : ''}
                        {expiresAt && client.state === 'expired'
                          ? ` · expirou em ${expiresAt}`
                          : ''}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Desativar é irreversível: não há como reativar um cliente. Para voltar a integrar a
            mesma ferramenta, gere um novo client_id.
          </p>
        </div>
      </CardContent>

      {/* ─── CONFIRMAÇÃO DE DESATIVAÇÃO (RF-10/RF-11) ───────────────────── */}
      <Dialog
        open={Boolean(clientToDisable)}
        onOpenChange={(open) => {
          if (!open && !disabling) setClientToDisable(null);
        }}
      >
        <DialogContent className="max-w-md bg-background border-border">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-5" />
              Desativar integração
            </DialogTitle>
            <DialogDescription>
              Desativar &ldquo;{clientToDisable?.clientName}&rdquo;?
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-3 py-2 text-xs text-muted-foreground">
            <p>
              A ferramenta perde o acesso imediatamente: os tokens e sessões desse cliente serão
              revogados.
            </p>
            <p className="p-2.5 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive font-medium">
              A desativação é irreversível — não existe reativar. Para voltar a integrar, será
              preciso gerar um novo client_id e configurá-lo na ferramenta.
            </p>
            {clientToDisable?.origin === 'dynamic' && (
              <p className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                Este cliente foi registrado automaticamente pela ferramenta e pode estar sendo
                usado por outras pessoas: desativar revoga o acesso de todos que usam este mesmo
                cliente, não só o seu.
              </p>
            )}
          </DialogBody>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setClientToDisable(null)}
              disabled={disabling}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleDisableClient}
              disabled={disabling}
              className="gap-1.5"
            >
              {disabling ? <RefreshCw className="size-3.5 animate-spin" /> : <Ban className="size-3.5" />}
              Desativar irreversivelmente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
