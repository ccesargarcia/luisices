# Fluxo coordenado de deploy: dev e produção

## Objetivo

Manter `develop` como ambiente de validação e fazer o merge em `main` publicar automaticamente somente os componentes alterados. A publicação de produção não repete a suíte completa: ela depende do processo de validação concluído em `develop` e da proteção da branch `main`.

## Desenvolvimento (`develop`)

O workflow `.github/workflows/deploy-dev.yml` continua sendo o fluxo de integração e deploy de dev. Ele detecta as alterações e executa testes antes de publicar.

Ordem quando os componentes correspondentes mudarem:

1. Testes e validações exigidos pela mudança, incluindo a suíte de integração das regras Firestore para alterações de regras/índices.
2. Índices Firestore.
3. Cloud Functions afetadas, escolhidas pelo seletor de dependências.
4. Workers Cloudflare afetados.
5. Frontend.
6. Regras Firestore, RTDB e Storage por último.

Os jobs não relacionados à mudança são ignorados. O deploy de regras não repete o deploy dos índices. A publicação de rules permanece depois da aplicação, evitando publicar uma regra incompatível antes do restante do release.

Quando um push em `develop` corresponde exatamente ao merge de uma PR, o workflow só reutiliza a validação se a árvore de arquivos do merge for idêntica à árvore testada e os dois checks obrigatórios (`e2e-tests (1)` e `e2e-tests (2)`) tiverem sido aprovados na mesma execução completa da workflow `test-actions.yml`, cujo evento seja `pull_request` e cujo SHA seja exatamente o da cabeça testada da PR. Nesse caso, unitários/E2E não são repetidos após o merge. Se qualquer validação falhar, faltar, divergir ou não puder ser consultada, os testes normais permanecem antes do deploy. Pushes diretos continuam executando os testes necessários.

Quando a própria workflow `test-actions.yml` é disparada pelo push de merge em `develop`, ela usa a mesma prova (PR mesclada, árvore idêntica, dois shards aprovados na mesma execução) para não repetir a suíte. Pushes diretos, divergências ou falhas de consulta continuam executando os testes.

## Produção (`main`)

O workflow `.github/workflows/deploy-production.yml` é o único orquestrador automático disparado por push em `main`. Ele não executa novamente E2E/unitários; recebe apenas commits que foram aceitos pela política de proteção de branch.

O plano identifica alterações usando `git diff` nativo em relação ao commit anterior no `main`. As Functions alteradas são publicadas de acordo com o módulo afetado (`orders`, `users`, `whatsapp`, etc.), ou o backend completo com deploy particionado resiliente caso haja alterações abrangentes. Se for o commit inicial sem base anterior conhecida, a seleção é conservadora e inclui todas as Functions elegíveis.

Ordem de publicação:

1. Índices Firestore, quando alterados.
2. Functions afetadas, quando alteradas.
3. Worker(s) Cloudflare afetados (CDN e/ou API).
4. Purge de cache Cloudflare para metadados MCP, quando alterados.
5. Frontend, quando alterado.
6. Firestore, RTDB e Storage Rules, quando alteradas, sempre por último.

O workflow usa concorrência sem cancelamento para não interromper uma release já em andamento. Se uma etapa falhar, as etapas posteriores que dependem dela são bloqueadas e o resumo final marca a release como falha.

## Gate obrigatório antes do merge em `main`

O ruleset `Protect main: require validated PR` está ativo no GitHub e exige:

- Pull request para `main`, sem exigir aprovação humana.
- Os checks `e2e-tests (1)` e `e2e-tests (2)` concluídos com sucesso.
- Conversas de revisão resolvidas.
- Proibir push direto e force push em `main`.

Os dois checks executam a suíte antes do merge usando emuladores, incluindo unitários, integrações, lint, build e E2E. Nenhum teste automatizado escreve em dados reais de produção. Após o merge, o workflow publica apenas componentes identificados como alterados; uma checagem curta e não destrutiva confirma a saúde da aplicação.

## Promoção manual do Beta na Vercel

O workflow `.github/workflows/deploy-vercel-beta.yml` publica manualmente no projeto Vercel `luisices`, cujo ambiente Production atende os domínios Beta já associados ao projeto. Ele não é acionado por `push`, `pull_request` nem pelo merge deste PR. O ambiente `dev` e o Beta permanecem deploys distintos: Dev segue o fluxo de desenvolvimento; Beta só recebe um SHA escolhido explicitamente.

Procedimento:

1. Confirme que os checks e a validação do commit terminaram em `develop`.
2. Copie o SHA completo de 40 caracteres desse commit. O workflow exige que ele pertença ao histórico atual de `develop` e faz checkout exatamente desse SHA.
3. Em **Actions → Deploy to Vercel (Beta Manual Promotion) → Run workflow**, escolha `develop`, informe o SHA e confirme que o ambiente Production do projeto Vercel está configurado para Beta.
4. O workflow baixa as variáveis Production do projeto fixo e exige `LUISICES_DEPLOYMENT_ENV=beta`. O marcador reduz o risco de selecionar um ambiente errado, mas não valida cada credencial: antes de habilitar a promoção, revise no painel Vercel os valores e integrações usados pelo Beta. O deploy é bloqueado até esse marcador existir.
5. O job verifica, por requisições HTTP de leitura, a disponibilidade do gateway `https://api.beta.luisices.com.br/mcp`; depois compila e publica o SHA aprovado com `vercel deploy --prebuilt --prod`.

### Efeitos e limites

A única escrita externa do fluxo é a criação/publicação de um deployment Production no projeto Vercel fixo, que atualiza os aliases Beta já configurados nesse projeto. O workflow não altera a branch Production da Vercel, associa domínios, modifica DNS Cloudflare, sincroniza variáveis/secrets remotos nem altera domínios autorizados do Firebase Auth. A associação dos domínios e a autorização Firebase precisam estar prontas antes da promoção. O projeto, o time e o ambiente-alvo são fixos no workflow para evitar descoberta ambígua de projetos.

O workflow usa as variáveis Production já mantidas na Vercel; ele não as cria nem as corrige. Em uma inspeção anterior, havia variáveis com nomes de desenvolvimento nesse ambiente. Por isso, antes da primeira promoção, confirme no painel que as credenciais e URLs são as pretendidas para o Beta; não copie secrets `DEV_*` automaticamente para Production. O nome de uma variável, por si só, não prova qual projeto/conta seu valor acessa.

A verificação MCP é somente uma precondição de disponibilidade. Ela não publica nem altera o Worker, rotas OAuth ou contratos MCP. A promoção atualiza o frontend Beta, portanto uma mudança no frontend ainda pode alterar a experiência de login e a origem que conversa com o MCP; valide esse fluxo após a publicação. Não há impacto nos contratos do Copiloto/Gemini nem nas ferramentas/esquemas MCP por este workflow isoladamente.

Os dispatches manuais dos workflows de Functions, Cloudflare e índices continuam limitados a `dev`. O Pages de produção, as Rules de produção e os deploys de produção dos Workers/Functions são reutilizáveis e chamados pelo orquestrador. A promoção Beta na Vercel é uma exceção manual e separada, não é uma publicação em `main`.

## Secrets e permissões

Os workflows reutilizáveis recebem secrets com `secrets: inherit`. Conferir a existência de secrets de produção antes de ativar o fluxo:

- `FIREBASE_SERVICE_ACCOUNT_PROD` (ou o fallback legado usado no workflow).
- Secrets `PROD_VITE_FIREBASE_*` necessários ao build de produção.
- `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` se Workers forem publicados.
- Secrets de Functions e `PROD_ORIGIN_SECRET` se houver alteração de Functions.

O workflow chamador de Pages concede `pages: write` e `id-token: write`, necessários ao deploy do artifact. Não armazenar credenciais ou dados de clientes no repositório.

## Rollback operacional

1. Interromper novas promoções para `main` enquanto a release estiver sendo analisada.
2. Reverter o merge problemático em `develop`, validar os checks e promover o revert para `main`; o mesmo orquestrador publica o estado revertido.
3. Para Functions, preservar versões antigas dos secrets: o deploy automático já evita `functions:secrets:prune` em produção.
4. Rules e índices podem exigir rollback específico. Revisar a compatibilidade do schema e das regras antes de restaurar uma versão anterior; nunca remover índices em uso sem verificar consultas.
5. Confirmar manualmente os fluxos críticos em produção e monitorar erros/latência antes de retomar merges.

Este documento descreve o comportamento esperado dos workflows. A ativação inicial do orquestrador deve usar um PR de escopo controlado. A configuração da regra de rate limit WAF para acompanhamento e loja pública fica fora desse primeiro lote e exige uma promoção própria após validação em dev.
