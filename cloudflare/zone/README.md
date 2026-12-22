# Zona Cloudflare `luisices.com.br` via pipeline

Este diretório é a **fonte da verdade** das configurações da zona
`luisices.com.br` gerenciadas por código. O estado desejado vive em
[`zone.config.mjs`](./zone.config.mjs) e é aplicado pelo script
[`scripts/cloudflare-zone.mjs`](../../scripts/cloudflare-zone.mjs) através
do workflow [`.github/workflows/cloudflare-zone.yml`](../../.github/workflows/cloudflare-zone.yml).

## Escopo gerenciado

- **Settings da zona**: `security_level` (`medium`), `browser_check` (`on` —
  Browser Integrity Check), `min_tls_version` (`1.2`) e `ssl` (`strict`).
- **Bot management**: `fight_mode` (`false`). O Bot Fight Mode permanece
  desligado por decisão deliberada (risco de bloquear webhooks e monitores
  legítimos).
- **Rulesets de zona** (somente as regras listadas na config, nestas fases):
  - `http_request_firewall_custom` — exceção do BIC para clientes
    MCP/OAuth (máquina) + bloqueio de varredura de vulnerabilidades
    (probes `.env`/`.git`/wp/php/actuator).
  - `http_ratelimit` — limite das rotas públicas de acompanhamento/loja
    (30 requisições por 10 segundos).
  - `http_request_cache_settings` — bypass de cache do SPA, cache de
    assets Vite, cache agressivo do CDN de Storage e bypass de cache da
    API/MCP.
  - `http_request_dynamic_redirect` — redirect 301 dos subdomínios de
    loja para `luisices.com.br/loja`.

O `apply` é conservador: se encontrar qualquer regra **não gerenciada**
(`UNMANAGED`) num ruleset gerenciado, uma regra **duplicada** com ref
gerenciado (`DUPLICATE`, mesmo ref mais de uma vez no vivo), ou um
ruleset de fase gerenciada ausente (`MISSING`), ele aborta sem escrever
nada. Regras desconhecidas nunca são apagadas ou alteradas por este
pipeline.

## O que NÃO é gerenciado aqui

- Rulesets gerenciados pela própria Cloudflare (managed rulesets).
- Registros DNS (incluindo DKIM e VPN/WireGuard — ver
  `scripts/fix-cloudflare-config.mjs`).
- Deploys de Workers (workflows `deploy-cloudflare*.yml` e scripts
  `cloudflare:deploy:*` do `package.json`).
- Page Rules, certificados e qualquer recurso fora da lista acima.

## Como mudar uma regra (fluxo obrigatório)

1. Edite `cloudflare/zone/zone.config.mjs`.
2. Rode os testes locais:
   `node --test scripts/cloudflare-zone.test.mjs scripts/cloudflare-zone.review.test.mjs`.
3. Abra um PR para `develop`. No PR o workflow roda **somente os
   testes** (sem secrets — o script do PR nunca executa com o token da
   Cloudflare no ambiente).
4. **Antes do merge**, dispare manualmente o workflow
   **Cloudflare - Zona via Pipeline (Plan/Apply)** via
   `workflow_dispatch` com `mode=plan` **a partir da branch do PR** e
   confira o plano real no resumo do job ou no artefato
   `cloudflare-zone-plan`.
5. Após o merge, rode manualmente o mesmo workflow via
   `workflow_dispatch` com `mode=apply` e `confirm=APLICAR`. O job de
   apply só roda a partir das branches `main` ou `develop`.
6. O job de apply executa plan → apply → plan de verificação. Só é
   sucesso se o plano pós-apply tiver **0 diferenças**.

Nunca há apply automático em push/merge.

## Comandos locais

```bash
# Plano contra a API (exige CLOUDFLARE_API_TOKEN no ambiente)
npm run cloudflare:zone:plan

# Apply contra a API (idem; falha fechado se houver UNMANAGED/MISSING)
npm run cloudflare:zone:apply

# Offline, contra fixture (sem token, sem rede)
node scripts/cloudflare-zone.mjs plan --fixture <arquivo.json>
node --test scripts/cloudflare-zone.test.mjs scripts/cloudflare-zone.review.test.mjs
```

## Escritores legados

- `scripts/ensure-mcp-cache-bypass.mjs` e
  `scripts/ensure-order-tracking-rate-limit.mjs` convergem para os
  **mesmos valores** declarados nesta config (cache bypass da API/MCP e
  rate limit público, respectivamente). A config é a referência; se um
  valor mudar, mude primeiro aqui.
- Alinhamento de refs: a ref desejada do
  `ensure-order-tracking-rate-limit.mjs` é
  `luisices_public_tracking_rate_limit` — **a mesma ref** gerenciada por
  esta config (antes era `luisices_public_endpoints_rate_limit`, que o
  pipeline classificaria como `UNMANAGED` se o ensure criasse a regra do
  zero). A ref antiga e as demais refs legadas
  (`luisices_public_catalog_read_rate_limit`,
  `luisices_public_catalog_checkout_rate_limit`) permanecem na lista de
  refs legadas do ensure, para ele continuar encontrando e preservando
  regras já existentes com qualquer uma delas.
- `scripts/fix-cloudflare-config.mjs` **não toca mais nos settings da
  zona** (BIC, `security_level`, TLS mínimo, SSL): ele cuida apenas de
  DNS/DKIM/VPN. Settings da zona são exclusivos deste pipeline.
- **Sem migração automática de ref legada:** nenhum script renomeia a
  ref de uma regra já existente (o ensure preserva a ref atual via PATCH
  com `ref: current.ref`). Se o primeiro `plan` acusar `UNMANAGED` em
  `luisices_public_endpoints_rate_limit` — ou seja, se a regra viva do
  rate limit estiver sob a ref antiga — a correção é **manual, uma única
  vez, antes do primeiro apply**: apagar a regra antiga no painel da
  Cloudflare e rodar o apply do pipeline, que a recria com a ref
  gerenciada `luisices_public_tracking_rate_limit`. Não rode o apply com
  `UNMANAGED` presente: ele falha fechado de propósito.
