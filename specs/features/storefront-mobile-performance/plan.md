# Plano de entrega — loja pública rápida

1. **H1 (concluída localmente):** acrescentar variante mobile opcional ao modelo; gerar/upload no navegador; renderizar por `<picture>` sem recorte; garantir exclusão e compatibilidade legada; testar fail-first em mobile e desktop e colisão de uploads concorrentes. Typecheck, suítes QA e revisão rígida independente passaram; sem deploy.
2. **H2 (implementada localmente; revisão pendente):** reconciliar bundle/waterfall e contrato de `catalogVersion`; isolar a instância pública de Firestore e dividir chunks por serviço, preservando o listener e o fallback existentes.
3. **H3 (implementada localmente; revisão pendente):** rastrear o initiator do chunk de charts e extrair `clsx` para chunk pequeno compartilhado; manter os gráficos nos relatórios.
4. **H4:** localizar configuração de GTM, revisar política de carregamento Sentry e medir CSS; otimizar apenas oportunidades confirmadas.
5. **H5:** reproduzir e atribuir 404/timeouts no build e rota atuais antes de alterar; cobrir as causas confirmadas.
6. **H6:** repetir Lighthouse e testes de interação sob condições documentadas; comparação e revisão rígida independente integral.
7. **H7:** definir 3:1 como contrato de upload no serviço e na tela de personalização; recusar proporções divergentes antes do Storage sem recortar a arte; oferecer salvamento explícito de legenda/link por banner usando o lote privado/público existente. Cobrir dimensões aceitas/rejeitadas, gravação nos dois documentos, concorrência com upload/save geral e reload do editor/carrossel.
8. **H8 — propagação da ordem dos banners:** ao salvar a lista ou uma configuração do carrossel, incrementar `catalogVersion` na mesma escrita pública; deduplicar só requisições iniciais simultâneas, não respostas já concluídas. Cobrir atualização ao vivo, reentrada na rota, alterações privadas sem invalidação e reset/banner único.

Cada história será revisada e validada antes da seguinte. Alterações de código incluem `npm run typecheck`, testes focados e documentação revisada. Nenhuma história autoriza deploy.
