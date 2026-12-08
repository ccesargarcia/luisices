import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AiToolsExecutor } = require('../../functions/ai/tools.js');
const { AiDataRepositories } = require('../../functions/ai/repositories.js');

describe('MCP catálogo de loja', () => {
  it('não lê dados sem permissão explícita da loja', async () => {
    const getStoreProducts = vi.fn();
    const tools = new AiToolsExecutor({ getStoreProducts });
    await expect(tools.executeListStoreProducts({}, { uid: 'u', permissions: {} })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(tools.executeListStoreProducts({}, { uid: "u", active: false, permissions: { store: true } })).rejects.toMatchObject({ code: "permission-denied" });
    expect(getStoreProducts).not.toHaveBeenCalled();
  });

  it("permite proprietário ativo com permissão de loja", async () => {
    const getStoreProducts = vi.fn().mockResolvedValue([]);
    const tools = new AiToolsExecutor({ getStoreProducts });
    await expect(tools.executeListStoreProducts({}, { uid: "owner", active: true, isUser: true, permissions: { store: true } })).resolves.toMatchObject({ success: true });
    expect(getStoreProducts).toHaveBeenCalledWith({ includeInactive: true });
  });

  it('devolve os campos da vitrine para perfil autorizado', async () => {
    const product = { name: 'Topo', price: 5, description: 'Papel', leadTimeDays: 3, badge: 'Novo', isCustomizable: true, status: 'paused', internalProductId: 'p1' };
    const snap = { docs: [{ id: 's1', data: () => product }] };
    const query = { limit: () => ({ get: async () => snap }) };
    const db = { collection: () => ({ ...query, where: () => query }) };
    const tools = new AiToolsExecutor(new AiDataRepositories(db));
    const result = await tools.executeListStoreProducts({}, { uid: 'u', active: true, permissions: { storeProducts: { view: true } } });
    expect(result.products[0]).toMatchObject({ ...product, id: 's1' });
  });
});
