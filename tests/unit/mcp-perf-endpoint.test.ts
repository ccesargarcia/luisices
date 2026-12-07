import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createHash as sha256 } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { buildOpenApiSchema } from '../../functions/mcp/openapi.js';
import {
  clearOAuthCaches,
  consumeSharedRateLimits,
  validateOAuthAccessToken,
} from '../../functions/mcp/oauth.js';

const requireFromHere = createRequire(import.meta.url);
const accessToken = (label: string) => `lui_oauth_at_${sha256('sha256').update(label).digest('hex')}`;

function createMockRes() {
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.setHeader = (key: string, value: string) => { res.headers[key] = value; return res; };
  res.getHeader = (key: string) => res.headers[key];
  res.removeHeader = (key: string) => { delete res.headers[key]; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; res.emit('finish'); return res; };
  res.send = (body: unknown) => { res.body = body; res.emit('finish'); return res; };
  res.end = (body?: unknown) => { if (body !== undefined) res.body = body; res.emit('finish'); return res; };
  return res;
}

describe('MCP Endpoint Performance & Zero-Staleness Optimizations', () => {
  beforeEach(() => {
    clearOAuthCaches();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. Lazy loading de openapi.js e aiServices.js em endpoint.js', () => {
    it('não carrega openapi.js nem aiServices.js no boot nem em /health, initialize, ping e /.well-known/*', async () => {
      const endpointPath = requireFromHere.resolve('../../functions/mcp/endpoint.js');
      const openapiPath = requireFromHere.resolve('../../functions/mcp/openapi.js');
      const aiServicesPath = requireFromHere.resolve('../../functions/mcp/aiServices.js');

      const cache = requireFromHere.cache;
      const saved = {
        endpoint: cache[endpointPath],
        openapi: cache[openapiPath],
        aiServices: cache[aiServicesPath],
      };

      delete cache[endpointPath];
      delete cache[openapiPath];
      delete cache[aiServicesPath];

      try {
        const requireFromFunctions = createRequire(endpointPath);
        const firebaseApp = requireFromFunctions('firebase-admin/app');
        if (firebaseApp.getApps().length === 0) {
          firebaseApp.initializeApp({ projectId: 'demo-luisices-perf-test' });
        }
        const endpointModule = requireFromHere(endpointPath);
        expect(typeof endpointModule.chatGptToolsEndpoint).toBe('function');
        expect(typeof endpointModule.executeScopedToolByName).toBe('function');
        expect(typeof endpointModule.buildBearerChallenge).toBe('function');
        expect(cache[openapiPath]).toBeUndefined();
        expect(cache[aiServicesPath]).toBeUndefined();

        // /health
        const healthRes = createMockRes();
        await endpointModule.chatGptToolsEndpoint(
          { method: 'GET', path: '/health', headers: {} },
          healthRes,
        );
        expect(healthRes.statusCode).toBe(200);
        expect(cache[openapiPath]).toBeUndefined();
        expect(cache[aiServicesPath]).toBeUndefined();

        // /.well-known/oauth-protected-resource
        const wellKnownRes = createMockRes();
        await endpointModule.chatGptToolsEndpoint(
          { method: 'GET', path: '/.well-known/oauth-protected-resource', headers: {} },
          wellKnownRes,
        );
        expect(wellKnownRes.statusCode).toBe(200);
        expect(cache[openapiPath]).toBeUndefined();
        expect(cache[aiServicesPath]).toBeUndefined();

        // MCP initialize & ping
        const initRes = createMockRes();
        await endpointModule.chatGptToolsEndpoint(
          { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } },
          initRes,
        );
        expect(initRes.statusCode).toBe(200);

        const pingRes = createMockRes();
        await endpointModule.chatGptToolsEndpoint(
          { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 2, method: 'ping' } },
          pingRes,
        );
        expect(pingRes.statusCode).toBe(200);
        expect(cache[openapiPath]).toBeUndefined();
        expect(cache[aiServicesPath]).toBeUndefined();

        // /openapi.json carrega openapi.js sob demanda, mas continua sem carregar aiServices.js
        const openApiRes = createMockRes();
        await endpointModule.chatGptToolsEndpoint(
          { method: 'GET', path: '/openapi.json', headers: {} },
          openApiRes,
        );
        expect(openApiRes.statusCode).toBe(200);
        expect(openApiRes.body.openapi).toBe('3.0.3');
        expect(cache[openapiPath]).toBeDefined();
        expect(cache[aiServicesPath]).toBeUndefined();
      } finally {
        if (saved.endpoint) cache[endpointPath] = saved.endpoint;
        else delete cache[endpointPath];
        if (saved.openapi) cache[openapiPath] = saved.openapi;
        else delete cache[openapiPath];
        if (saved.aiServices) cache[aiServicesPath] = saved.aiServices;
        else delete cache[aiServicesPath];
      }
    });
  });

  describe('2. Memoização de buildOpenApiSchema(baseUrl, grantedScopes)', () => {
    it('retorna a mesma referência memoizada para a mesma baseUrl e escopos equivalentes em ordem distinta', () => {
      const baseUrl = 'https://api.dev.luisices.com.br/chatGptToolsEndpoint';
      const schemaA = buildOpenApiSchema(baseUrl, ['orders:read', 'customers:read', 'orders:read']);
      const schemaB = buildOpenApiSchema(baseUrl, ['customers:read', 'orders:read']);
      expect(schemaA).toBe(schemaB);

      const fullA = buildOpenApiSchema(baseUrl, null);
      const fullB = buildOpenApiSchema(baseUrl, ['*']);
      expect(fullA).toBe(fullB);

      const emptySchema = buildOpenApiSchema(baseUrl, []);
      expect(emptySchema).not.toBe(fullA);
      expect(Object.keys(emptySchema.paths)).toEqual([]);

      const prodSchema = buildOpenApiSchema('https://api.luisices.com.br/chatGptToolsEndpoint', ['orders:read', 'customers:read']);
      expect(prodSchema).not.toBe(schemaA);
      expect(prodSchema.servers[0].url).toBe('https://api.luisices.com.br/chatGptToolsEndpoint');
    });
  });

  describe('3. Leitura em tempo real de oauthClients e otimização de oauthRateLimits', () => {
    it('lê oauthClients em tempo real sem cache e bloqueia imediatamente quando enabled=false', async () => {
      const reads = {
        oauthClients: 0,
        oauthAccessTokens: 0,
        oauthSessions: 0,
        userProfiles: 0,
      };
      let clientEnabled = true;
      let userActive = true;

      const mockDb: any = {
        collection: (colName: string) => ({
          doc: () => ({
            get: async () => {
              if (colName in reads) (reads as any)[colName] += 1;
              if (colName === 'oauthAccessTokens') {
                return {
                  exists: true,
                  data: () => ({
                    userId: 'user_cache_test',
                    clientId: 'client_1234567890abcdef12345678',
                    sessionId: 'sess_cache_test',
                    authTime: Math.floor(Date.now() / 1000),
                    scopes: ['orders:read'],
                    iss: 'https://api.dev.luisices.com.br',
                    aud: 'https://api.dev.luisices.com.br',
                    expiresAt: Date.now() + 3600_000,
                  }),
                };
              }
              if (colName === 'oauthSessions') {
                return {
                  exists: true,
                  data: () => ({
                    userId: 'user_cache_test',
                    clientId: 'client_1234567890abcdef12345678',
                    iss: 'https://api.dev.luisices.com.br',
                    aud: 'https://api.dev.luisices.com.br',
                    expiresAt: Date.now() + 3600_000,
                    active: true,
                    revoked: false,
                  }),
                };
              }
              if (colName === 'oauthClients') {
                return { exists: true, data: () => ({ enabled: clientEnabled }) };
              }
              if (colName === 'userProfiles') {
                return {
                  exists: true,
                  data: () => ({
                    uid: 'user_cache_test',
                    role: 'funcionario',
                    active: userActive,
                    permissions: { mcpAccess: true, orders: { view: true }, mcpScopes: ['orders:read'] },
                  }),
                };
              }
              return { exists: false };
            },
          }),
        }),
        runTransaction: async (work: any) => work({
          get: async () => ({ exists: false, data: () => undefined }),
          set: () => {},
        }),
      };

      const token = accessToken('client-realtime-test');
      const first = await validateOAuthAccessToken(token, mockDb);
      expect(first.success).toBe(true);
      expect(reads.oauthClients).toBe(1);
      expect(reads.userProfiles).toBe(1);

      // Segunda chamada relê oauthClients em tempo real (sem cache de 5 min)
      const second = await validateOAuthAccessToken(token, mockDb);
      expect(second.success).toBe(true);
      expect(reads.oauthClients).toBe(2);
      expect(reads.oauthAccessTokens).toBe(2);
      expect(reads.oauthSessions).toBe(2);
      expect(reads.userProfiles).toBe(2);

      // Desabilitar o client bloqueia imediatamente (zero staleness)
      clientEnabled = false;
      const clientDisabled = await validateOAuthAccessToken(token, mockDb);
      expect(clientDisabled.success).toBe(false);
      expect(clientDisabled.code).toBe('INVALID_CLIENT');
      expect(reads.oauthClients).toBe(3);

      // Reabilitar client e desativar usuário também bloqueia imediatamente
      clientEnabled = true;
      userActive = false;
      const deactivated = await validateOAuthAccessToken(token, mockDb);
      expect(deactivated.success).toBe(false);
      expect(deactivated.code).toBe('USER_INACTIVE');
      expect(reads.oauthClients).toBe(4);
      expect(reads.userProfiles).toBe(4);
    });

    it('evita runTransaction por request normal abaixo do limite e mantém enforcement no limite', async () => {
      const store = new Map<string, any>();
      let txCount = 0;

      const mockDb: any = {
        collection: (name: string) => ({
          doc: (id: string) => ({
            key: `${name}/${id}`,
          }),
        }),
        runTransaction: async (work: any) => {
          txCount += 1;
          const writes: Array<() => void> = [];
          const tx = {
            get: async (ref: { key: string }) => {
              const val = store.get(ref.key);
              return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
            },
            set: (ref: { key: string }, data: any) => writes.push(() => store.set(ref.key, { ...data })),
          };
          const res = await work(tx);
          writes.forEach((fn) => fn());
          return res;
        },
      };

      const limits = [
        { key: 'mcp-key:perf_key_1', limit: 60 },
        { key: 'mcp-user:perf_user_1', limit: 600 },
      ];

      // 45 chamadas normais (< 80% de 60 = 48): deve usar pouquíssimas transações
      for (let i = 0; i < 45; i += 1) {
        const res = await consumeSharedRateLimits(mockDb, limits);
        expect(res.allowed).toBe(true);
      }
      expect(txCount).toBeLessThan(10);

      // Completa até 60 e verifica que a 61ª é bloqueada
      for (let i = 45; i < 60; i += 1) {
        const res = await consumeSharedRateLimits(mockDb, limits);
        expect(res.allowed).toBe(true);
      }
      const blocked = await consumeSharedRateLimits(mockDb, limits);
      expect(blocked).toEqual({ allowed: false, exceededIndex: 0 });
    });

    it('nunca ultrapassa o limite global sob múltiplas instâncias concorrentes usando quota lease', async () => {
      const store = new Map<string, any>();
      let txQueue = Promise.resolve();
      let totalTx = 0;

      const createInstanceDb = () => ({
        collection: (name: string) => ({
          doc: (id: string) => ({ key: `${name}/${id}` }),
        }),
        runTransaction: (work: any) => {
          const run = txQueue.then(async () => {
            totalTx += 1;
            const writes: Array<() => void> = [];
            const tx = {
              get: async (ref: { key: string }) => {
                await Promise.resolve();
                const val = store.get(ref.key);
                return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
              },
              set: (ref: { key: string }, data: any) => writes.push(() => store.set(ref.key, { ...data })),
            };
            const res = await work(tx);
            writes.forEach((fn) => fn());
            return res;
          });
          txQueue = run.catch(() => {});
          return run;
        },
      });

      // 4 instâncias independentes compartilhando o mesmo Firestore
      const instances = [createInstanceDb(), createInstanceDb(), createInstanceDb(), createInstanceDb()];
      const limits = [
        { key: 'mcp-key:multi_instance_key', limit: 60 },
        { key: 'mcp-user:multi_instance_user', limit: 600 },
      ];

      // Dispara 100 requisições concorrentes distribuídas entre as 4 instâncias
      const results = await Promise.all(
        Array.from({ length: 100 }, (_, i) => consumeSharedRateLimits(instances[i % instances.length], limits)),
      );

      const allowedCount = results.filter((r) => r.allowed).length;
      const blockedResults = results.filter((r) => !r.allowed);

      expect(allowedCount).toBe(60);
      expect(blockedResults).toHaveLength(40);
      expect(blockedResults.every((r) => r.exceededIndex === 0)).toBe(true);
      // Reduz transações nas requisições aceitas (55 total vs 100 sem lease; 40 são das rejeições pós-limite)
      expect(totalTx).toBeLessThan(65);

      // Também valida limite pequeno (< 20): reserva 1 por vez para não causar starvation
      const smallLimits = [{ key: 'mcp-key:small_limit_key', limit: 7 }];
      const smallResults = await Promise.all(
        Array.from({ length: 15 }, (_, i) => consumeSharedRateLimits(instances[i % instances.length], smallLimits)),
      );
      expect(smallResults.filter((r) => r.allowed)).toHaveLength(7);
      expect(smallResults.filter((r) => !r.allowed)).toHaveLength(8);
    });

    it('limpa o mapa de quota leases em clearOAuthCaches()', async () => {
      const store = new Map<string, any>();
      let txCount = 0;

      const mockDb: any = {
        collection: (name: string) => ({
          doc: (id: string) => ({ key: `${name}/${id}` }),
        }),
        runTransaction: async (work: any) => {
          txCount += 1;
          const writes: Array<() => void> = [];
          const tx = {
            get: async (ref: { key: string }) => {
              const val = store.get(ref.key);
              return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
            },
            set: (ref: { key: string }, data: any) => writes.push(() => store.set(ref.key, { ...data })),
          };
          const res = await work(tx);
          writes.forEach((fn) => fn());
          return res;
        },
      };

      const limits = [{ key: 'mcp-key:clear_cache_key', limit: 60 }];
      expect((await consumeSharedRateLimits(mockDb, limits)).allowed).toBe(true);
      expect(txCount).toBe(1);

      // Próxima chamada usa o lease local (0 novas transações)
      expect((await consumeSharedRateLimits(mockDb, limits)).allowed).toBe(true);
      expect(txCount).toBe(1);

      // Limpar caches descarta o lease local e força nova transação na chamada seguinte
      clearOAuthCaches();
      expect((await consumeSharedRateLimits(mockDb, limits)).allowed).toBe(true);
      expect(txCount).toBe(2);
    });

    it('não reutiliza lease local de limit=600 quando chamada posterior exige limit=120 e bloqueia na 121ª requisição', async () => {
      const store = new Map<string, any>();
      let txCount = 0;

      const mockDb: any = {
        collection: (name: string) => ({
          doc: (id: string) => ({ key: `${name}/${id}` }),
        }),
        runTransaction: async (work: any) => {
          txCount += 1;
          const writes: Array<() => void> = [];
          const tx = {
            get: async (ref: { key: string }) => {
              const val = store.get(ref.key);
              return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
            },
            set: (ref: { key: string }, data: any) => writes.push(() => store.set(ref.key, { ...data })),
          };
          const res = await work(tx);
          writes.forEach((fn) => fn());
          return res;
        },
      };

      const highLimit = [{ key: 'mcp-user:u1', limit: 600 }];
      const lowLimit = [{ key: 'mcp-user:u1', limit: 120 }];

      // 120 requisições sob limit=600 (reserva exatamente até 120 em lotes de 10)
      for (let i = 0; i < 120; i += 1) {
        const res = await consumeSharedRateLimits(mockDb, highLimit);
        expect(res.allowed).toBe(true);
      }

      // 121ª requisição sob limit=120 deve ser bloqueada
      const blockedAt121 = await consumeSharedRateLimits(mockDb, lowLimit);
      expect(blockedAt121).toEqual({ allowed: false, exceededIndex: 0 });

      // Mesmo se uma chamada sob limit=600 reservar além de 120 (deixando leaseRemaining > 0),
      // uma chamada seguinte sob limit=120 NÃO pode reutilizar o lease local
      const allowedHigh = await consumeSharedRateLimits(mockDb, highLimit);
      expect(allowedHigh.allowed).toBe(true);
      const txBeforeLowCheck = txCount;
      const blockedAfterHighLease = await consumeSharedRateLimits(mockDb, lowLimit);
      expect(blockedAfterHighLease).toEqual({ allowed: false, exceededIndex: 0 });
      expect(txCount).toBe(txBeforeLowCheck + 1);
    });

    it('em múltiplas instâncias, não reutiliza lease de limit=600 com reservedUpTo<=120 para limit=120 após outra instância atingir 120', async () => {
      const store = new Map<string, any>();
      let txCountA = 0;

      const createInstanceDb = (onTx?: () => void) => ({
        collection: (name: string) => ({
          doc: (id: string) => ({ key: `${name}/${id}` }),
        }),
        runTransaction: async (work: any) => {
          onTx?.();
          const writes: Array<() => void> = [];
          const tx = {
            get: async (ref: { key: string }) => {
              const val = store.get(ref.key);
              return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
            },
            set: (ref: { key: string }, data: any) => writes.push(() => store.set(ref.key, { ...data })),
          };
          const res = await work(tx);
          writes.forEach((fn) => fn());
          return res;
        },
      });

      const dbA = createInstanceDb(() => { txCountA += 1; });
      const dbB = createInstanceDb();

      const highLimit = [{ key: 'mcp-user:multi_p2', limit: 600 }];
      const lowLimit = [{ key: 'mcp-user:multi_p2', limit: 120 }];

      // Instância A reserva 10 sob limit=600 (reservedUpTo=10 <= 120, leaseRemaining=9, acquiredLimit=600)
      const firstA = await consumeSharedRateLimits(dbA, highLimit);
      expect(firstA.allowed).toBe(true);
      expect(txCountA).toBe(1);

      // Instância B consome os 110 restantes até atingir count=120 no Firestore
      for (let i = 0; i < 110; i += 1) {
        const resB = await consumeSharedRateLimits(dbB, highLimit);
        expect(resB.allowed).toBe(true);
      }

      // Instância A recebe requisição com limit=120: não pode reutilizar o lease de limit=600,
      // deve revalidar no Firestore (txCountA -> 2) e ser bloqueada
      const blockedA = await consumeSharedRateLimits(dbA, lowLimit);
      expect(blockedA).toEqual({ allowed: false, exceededIndex: 0 });
      expect(txCountA).toBe(2);
    });

    it('revalida janela dentro da transação quando retry/atraso atravessa virada de hora sem sobrescrever contador da nova janela', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(3_599_900); // 100ms antes da virada da hora (windowStart = 0)

      const store = new Map<string, any>();
      const setHistory: Array<{ key: string; data: any }> = [];
      let txCount = 0;

      const mockDb: any = {
        collection: (name: string) => ({
          doc: (id: string) => ({ key: `${name}/${id}` }),
        }),
        runTransaction: async (work: any) => {
          txCount += 1;
          // Na 1ª transação, simula retry/atraso que atravessa a virada de hora (windowStart = 3_600_000)
          // e outra instância já gravou count=4 na nova hora
          if (txCount === 1) {
            const keyHash = sha256('sha256').update('mcp-key:window_retry_key').digest('hex');
            store.set(`oauthRateLimits/${keyHash}`, {
              count: 4,
              windowStart: 3_600_000,
              updatedAt: 3_600_050,
            });
            vi.setSystemTime(3_600_100);
          }

          const writes: Array<() => void> = [];
          const tx = {
            get: async (ref: { key: string }) => {
              const val = store.get(ref.key);
              return { exists: Boolean(val), data: () => (val ? { ...val } : undefined) };
            },
            set: (ref: { key: string }, data: any) => {
              writes.push(() => {
                setHistory.push({ key: ref.key, data: { ...data } });
                store.set(ref.key, { ...data });
              });
            },
          };
          const res = await work(tx);
          writes.forEach((fn) => fn());
          return res;
        },
      };

      const limits = [{ key: 'mcp-key:window_retry_key', limit: 60 }];
      const result = await consumeSharedRateLimits(mockDb, limits);
      expect(result).toEqual({ allowed: true, exceededIndex: -1 });
      // 1ª transação detectou virada de hora e abortou sem gravar; 2ª transação adquiriu lease na nova janela
      expect(txCount).toBe(2);
      expect(setHistory).toHaveLength(1);
      expect(setHistory[0].data.windowStart).toBe(3_600_000);
      expect(setHistory[0].data.count).toBe(14); // 4 existentes na nova hora + 10 de lease

      // Próxima requisição na nova hora usa o lease local recém-adquirido (sem nova transação)
      const nextResult = await consumeSharedRateLimits(mockDb, limits);
      expect(nextResult).toEqual({ allowed: true, exceededIndex: -1 });
      expect(txCount).toBe(2);
    });
  });
});
