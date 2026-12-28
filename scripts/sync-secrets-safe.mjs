#!/usr/bin/env node
/**
 * Sincronização Inteligente de Segredos com o Google Secret Manager.
 *
 * Evita a criação desnecessária de versões idênticas a cada deploy,
 * comparando o hash/valor com a versão ativa (latest) antes de criar nova versão.
 * Quando a versão `latest` não está ENABLED (ex.: DESTROYED ou DISABLED),
 * consulta os metadados da versão e adiciona uma nova versão ENABLED para
 * auto-curar o alias `latest`.
 *
 * Uso:
 *   node scripts/sync-secrets-safe.mjs --project=luisices-dev
 */

import { createRequire } from 'node:module';

// Deploys de Functions instalam apenas functions/node_modules. Resolva a
// dependência declarada nesse pacote, independentemente do diretório atual.
const requireFunctions = createRequire(new URL('../functions/package.json', import.meta.url));

const args = process.argv.slice(2);
const projectArg = args.find((a) => a.startsWith('--project='));
const keyFileArg = args.find((a) => a.startsWith('--key-file='));

const credentialsPath = keyFileArg ? keyFileArg.split('=')[1] : process.env.GOOGLE_APPLICATION_CREDENTIALS;
let projectId = projectArg ? projectArg.split('=')[1] : (process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID);

const SECRETS_TO_SYNC = [
  { name: 'ORIGIN_SECRET', value: process.env.ORIGIN_SECRET },
  { name: 'ALEXA_IDENTITY_HMAC_KEY', value: process.env.ALEXA_HMAC || process.env.ALEXA_IDENTITY_HMAC_KEY },
  { name: 'RESEND_API_KEY', value: process.env.RESEND_API_KEY },
  { name: 'RESEND_WEBHOOK_SECRET', value: process.env.RESEND_WEBHOOK_SECRET },
  { name: 'EVOLUTION_API_KEY', value: process.env.EVOLUTION_API_KEY },
  { name: 'GEMINI_API_KEY', value: process.env.GEMINI_API_KEY },
  // OPCIONAL: token do Gemma 4 (Workers AI) da lojinha, atrás de flag
  // desligada por padrão. Sem valor no ambiente, o loop abaixo pula o
  // item em silêncio (continue) — ausência NUNCA falha a sincronização.
  { name: 'CLOUDFLARE_WORKERS_AI_TOKEN', value: process.env.CLOUDFLARE_WORKERS_AI_TOKEN },
  { name: 'COPILOT_TELEMETRY_SALT', value: process.env.COPILOT_TELEMETRY_SALT },
  { name: 'SUPERFRETE_SANDBOX_TOKEN', value: process.env.SUPERFRETE_SANDBOX_TOKEN },
  { name: 'ORDER_TRACKING_ENCRYPTION_KEY', value: process.env.ORDER_TRACKING_ENCRYPTION_KEY },
];

/**
 * Inspeciona a versão `latest` de um secret existente para decidir a ação do sync:
 * - ENABLED com valor igual → `skip`
 * - ENABLED com valor diferente → `add` (`changed`)
 * - 404 (sem versões) → `add` (`missing`)
 * - 400 no `:access` com metadata `DISABLED`/`DESTROYED` → `add` (`latest-unavailable`)
 * - Qualquer outro erro (403, 5xx, metadata indisponível ou `ENABLED`) → `fail`
 *
 * Nunca inclui valores de secret nos dados retornados.
 */
export async function inspectLatestSecretVersion({
  secretPath,
  headers,
  trimmedValue,
  fetchImpl = fetch,
}) {
  const accessRes = await fetchImpl(
    `https://secretmanager.googleapis.com/v1/${secretPath}/versions/latest:access`,
    { headers },
  );

  if (accessRes.ok) {
    const accessData = await accessRes.json();
    const currentValBase64 = accessData?.payload?.data || '';
    const currentValue = Buffer.from(currentValBase64, 'base64').toString('utf-8');

    if (currentValue === trimmedValue) {
      return { action: 'skip' };
    }
    return { action: 'add', reason: 'changed' };
  }

  if (accessRes.status === 404) {
    return { action: 'add', reason: 'missing' };
  }

  const errText = await accessRes.text();

  if (accessRes.status === 400) {
    const metaRes = await fetchImpl(
      `https://secretmanager.googleapis.com/v1/${secretPath}/versions/latest`,
      { headers },
    );

    if (metaRes.ok) {
      const meta = await metaRes.json();
      const state = meta?.state;
      if (state === 'DISABLED' || state === 'DESTROYED') {
        return {
          action: 'add',
          reason: 'latest-unavailable',
          state,
          versionName: meta?.name?.split('/').pop() || 'latest',
        };
      }
    }
  }

  return {
    action: 'fail',
    status: accessRes.status,
    error: `Falha ao ler versão atual (${accessRes.status}): ${errText}`,
  };
}

async function main() {
  const { GoogleAuth } = requireFunctions('google-auth-library');
  console.log('='.repeat(70));
  console.log('🔒 SINCRONIZAÇÃO SEGURA DE SECRETS (ANTI-ACÚMULO DE VERSÕES)');
  console.log('='.repeat(70));

  const authOptions = {
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  };
  if (credentialsPath) {
    authOptions.keyFile = credentialsPath;
  }

  const auth = new GoogleAuth(authOptions);
  if (!projectId) {
    try {
      projectId = await auth.getProjectId();
    } catch {
      // fallback
    }
  }

  if (!projectId) {
    console.error('❌ ERRO: ID do projeto não informado.');
    process.exit(1);
  }

  console.log(`Projeto: ${projectId}`);

  const client = await auth.getClient();
  const tokenResponse = await client.getAccessToken();
  const token = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;

  if (!token) {
    console.error('❌ ERRO: Falha ao obter token de acesso Google Cloud.');
    process.exit(1);
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  let skippedCount = 0;
  let updatedCount = 0;
  let createdCount = 0;
  const failures = [];

  for (const item of SECRETS_TO_SYNC) {
    const { name, value } = item;
    if (!value || typeof value !== 'string' || value.trim().length === 0) {
      continue;
    }

    const trimmedValue = value.trim();
    const secretPath = `projects/${projectId}/secrets/${name}`;

    try {
      // 1. Verificar se o secret existe
      const getSecretRes = await fetch(`https://secretmanager.googleapis.com/v1/${secretPath}`, { headers });

      if (getSecretRes.status === 404) {
        // Secret não existe: criar o secret e adicionar a versão inicial
        console.log(`➕ Criando novo secret: ${name}...`);
        const createRes = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId}/secrets?secretId=${name}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            replication: { automatic: {} },
          }),
        });

        if (!createRes.ok) {
          const errText = await createRes.text();
          console.error(`❌ Falha ao criar secret ${name}: ${errText}`);
          failures.push({ name, error: `Falha ao criar: ${errText}` });
          continue;
        }

        // Adicionar versão inicial
        const addRes = await fetch(`https://secretmanager.googleapis.com/v1/${secretPath}:addVersion`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            payload: { data: Buffer.from(trimmedValue, 'utf-8').toString('base64') },
          }),
        });

        if (addRes.ok) {
          console.log(`   ✓ Criado e versão inicial adicionada.`);
          createdCount++;
        } else {
          const errText = await addRes.text();
          console.error(`   ✗ Falha ao adicionar versão inicial para ${name}: ${errText}`);
          failures.push({ name, error: `Falha ao adicionar versão inicial: ${errText}` });
        }
        continue;
      }

      if (!getSecretRes.ok) {
        const errText = await getSecretRes.text();
        console.error(`❌ Falha ao consultar secret ${name} (${getSecretRes.status}): ${errText}`);
        failures.push({ name, error: `Falha ao consultar: ${errText}` });
        continue;
      }

      // 2. Secret já existe: verificar o valor/estado da versão 'latest'
      const latestCheck = await inspectLatestSecretVersion({
        secretPath,
        headers,
        trimmedValue,
      });

      if (latestCheck.action === 'skip') {
        console.log(`⏩ ${name}: Valor idêntico à versão atual. Nenhuma versão criada ($0 custo).`);
        skippedCount++;
        continue;
      }

      if (latestCheck.action === 'fail') {
        console.error(`❌ Falha ao ler a versão atual de ${name} (${latestCheck.status}): ${latestCheck.error}`);
        failures.push({ name, error: latestCheck.error });
        continue;
      }

      if (latestCheck.reason === 'latest-unavailable') {
        const versionLabel = latestCheck.versionName === 'latest'
          ? 'latest'
          : `v${latestCheck.versionName}`;
        console.warn(`⚠️  ${name}: versão latest (${versionLabel}) está ${latestCheck.state}; gravando nova versão ENABLED para restaurar o latest.`);
      }

      // 3. O valor mudou ou não há versão ativa: adicionar nova versão
      console.log(`🔄 ${name}: Valor alterado ou atualizado. Gravando nova versão...`);
      const addVersionRes = await fetch(`https://secretmanager.googleapis.com/v1/${secretPath}:addVersion`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          payload: { data: Buffer.from(trimmedValue, 'utf-8').toString('base64') },
        }),
      });

      if (addVersionRes.ok) {
        const newVersion = await addVersionRes.json();
        const vNum = newVersion.name?.split('/').pop();
        console.log(`   ✓ Nova versão adicionada com sucesso: v${vNum}`);
        updatedCount++;
      } else {
        const errText = await addVersionRes.text();
        console.error(`   ✗ Falha ao atualizar ${name}: ${errText}`);
        failures.push({ name, error: `Falha ao adicionar nova versão: ${errText}` });
      }
    } catch (err) {
      console.error('❌ Erro inesperado ao processar secret:', name, err);
      failures.push({ name, error: err.message || String(err) });
    }
  }

  console.log('-'.repeat(70));
  console.log(`Resultado: ${skippedCount} inalterados (pulados), ${updatedCount} atualizados, ${createdCount} criados.`);
  if (failures.length > 0) {
    console.error(`❌ ${failures.length} segredo(s) falharam na sincronização:`);
    for (const f of failures) {
      console.error(`   - ${f.name}: ${f.error}`);
    }
    console.log('='.repeat(70));
    // Deixa stdout/stderr esvaziarem para não perder o resumo da falha.
    process.exitCode = 1;
  }
  console.log('='.repeat(70));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('❌ Erro fatal na sincronização de secrets:', err);
    process.exitCode = 1;
  });
}
