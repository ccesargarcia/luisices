# Catálogo de especificações de funcionalidades

Cada subpasta representa uma mudança coesa em andamento ou concluída. Este catálogo não substitui o inventário atual em `docs/FUNCIONALIDADES.md`.

| ID | Tema | Status | Observação |
|---|---|---|---|
| [order-lifecycle](order-lifecycle/spec.md) | Ciclo interno do pedido | Pronta (baseline) | Contrato atual de pedidos para orientar specs de mudanças futuras. |
| [public-store-checkout](public-store-checkout/spec.md) | Checkout público da loja | Pronta (baseline) | Vitrine, validação server-side, gestão e conversão para pedido interno. |
| [quote-to-order](quote-to-order/spec.md) | Conversão de orçamento | Pronta (baseline) | Conversão nativa, matemática financeira, vínculo transacional e divergências com MCP. A cobertura E2E de conflito está concluída na spec de integridade. |
| [quote-conversion-integrity](quote-conversion-integrity/spec.md) | Integridade na conversão de orçamento | Concluída | Backend, Rules e E2E de conflito validados; quatro shards passaram em Ubuntu 26.04. |
| [github-pages-origin-monitoring](github-pages-origin-monitoring/spec.md) | Certificado TLS de origem do GitHub Pages | Promoção pendente | Monitor independente da borda Cloudflare; publicação em `main` e heartbeat Kuma ainda pendentes. |
| [copilot-mcp-quality](copilot-mcp-quality/spec.md) | Consistência e avaliação de IA | Em andamento | T1–T3, T5 e T6 concluídas; a avaliação Gemini live (T4) permanece sem resultado pontuado e o fechamento final depende dessa evidência. |
| [vercel-beta-manual-promotion](vercel-beta-manual-promotion/spec.md) | Promoção manual do Beta na Vercel | Pronta | Workflow e documentação revisados; configurar marcador/revisar Production antes da primeira execução. |
| [vitest-alexa-date-fixtures](vitest-alexa-date-fixtures/spec.md) | Fixtures de data e diagnóstico Vitest | Em andamento | Suíte e typecheck locais passaram; aguarda CI e revisão Codex no novo head. |
| `<id-curto>` | Nova mudança | Rascunho | Crie uma pasta usando os modelos em `../templates/`. |

## Baseline do sistema existente

O comportamento implementado continua documentado em `docs/FUNCIONALIDADES.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md`, `functions/README.md` e documentos especializados listados em `docs/README.md`. Não copie esses guias para specs por módulo sem uma mudança concreta; use-os como contexto e mantenha-os como documentação viva.

Ao iniciar uma mudança, registre na spec as referências específicas e valide as afirmações contra código e regras atuais. Uma mudança transversal pode referenciar vários domínios.
