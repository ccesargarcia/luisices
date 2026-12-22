import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — PUREZA DA TROCA DE FONTE A PARTIR
 * DE LISTA (PR #379).
 *
 * Arquivo nascido como os ataques do revisor independente sobre a
 * correção do P2 do Codex no PR #379: depois de uma lista, a troca de
 * fonte exige a frase puramente referencial, para que marcador
 * acompanhado de texto novo não descarte a consulta do usuário.
 * A matriz cruza variações de captura indevida (que devem seguir
 * null) com trocas puras legítimas — com/sem cortesia e para todas as
 * fontes — nos três caminhos: seed de lista, reconstrução sem seed
 * (mensagem final) e trocas intermediárias do histórico.
 *
 * A conferência confirmou também 1 achado P3 pré-existente, de
 * direção segura, corrigido nesta suíte: no ramo sem seed, o gate de
 * entrada de parseCatalogFollowUp não reconhecia todo o vocabulário
 * de detectListSourceSwap e barrava "e nos insumos, por favor?",
 * "e internamente?" e "e internamente, por favor?" antes da
 * reconstrução, embora as mesmas trocas funcionassem com seed e como
 * intermediárias. O gate passou a reutilizar a detecção pura, sem
 * afrouxar as guardas contra frases não puras. NÃO apagar nem
 * enfraquecer testes deste arquivo: ele é a rede de regressão
 * permanente desta revisão.
 */

const {
  parseCatalogFollowUp,
} = require('../../../functions/ai/dynamicCatalogQueries');

const storeSeed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
const catalogSeed = { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 };
const supplySeed = { kind: 'search_list', source: 'supply', term: '', limit: 10, offset: 0 };

const storeHistory = [{ role: 'user', text: 'o que tem na lojinha?' }];
const supplyHistory = [{ role: 'user', text: 'quais os preços dos insumos?' }];

describe('revisor PR #379: captura indevida segue null (variações da frase do Codex)', () => {
  it('cortesia no MEIO: "e no catálogo, por favor, mostra os convites?" → null', () => {
    expect(parseCatalogFollowUp('e no catálogo, por favor, mostra os convites?', [], storeSeed)).toBeNull();
  });

  it('duas cortesias: "e no catálogo por favor por favor" → null', () => {
    expect(parseCatalogFollowUp('e no catálogo por favor por favor', [], storeSeed)).toBeNull();
  });

  it('duas cortesias mistas: "e no catálogo pfv por favor" → null', () => {
    expect(parseCatalogFollowUp('e no catálogo pfv por favor', [], storeSeed)).toBeNull();
  });

  it('cortesia no INÍCIO: "por favor, e no catálogo?" → null', () => {
    expect(parseCatalogFollowUp('por favor, e no catálogo?', [], storeSeed)).toBeNull();
  });

  it('texto antes da troca: "quero ver e no catálogo?" → null (seed e sem seed)', () => {
    expect(parseCatalogFollowUp('quero ver e no catálogo?', [], storeSeed)).toBeNull();
    expect(parseCatalogFollowUp('quero ver e no catálogo?', storeHistory)).toBeNull();
  });

  it('troca + "mostra mais" juntos → null (seed)', () => {
    expect(parseCatalogFollowUp('e no catálogo, mostra mais', [], storeSeed)).toBeNull();
    expect(parseCatalogFollowUp('mostra mais e no catálogo', [], storeSeed)).toBeNull();
    expect(parseCatalogFollowUp('e no catálogo mostra mais', storeHistory)).toBeNull();
  });

  it('pergunta embutida: "e no catálogo, qual o preço dos convites?" → null', () => {
    expect(parseCatalogFollowUp('e no catálogo, qual o preço dos convites?', [], storeSeed)).toBeNull();
  });

  it('pergunta nova com item: "e na lojinha, quanto custa a caneca?" com seed de lista → null', () => {
    expect(parseCatalogFollowUp('e na lojinha, quanto custa a caneca?', [], catalogSeed)).toBeNull();
  });

  it('termo novo embutido no marcador: "e no catálogo dos convites?" → null', () => {
    expect(parseCatalogFollowUp('e no catálogo dos convites?', [], storeSeed)).toBeNull();
  });

  it('"e internamente, mostra os convites?" → null', () => {
    expect(parseCatalogFollowUp('e internamente, mostra os convites?', [], storeSeed)).toBeNull();
  });

  it('"e nos insumos, mostra os papéis?" com seed de catálogo → null', () => {
    expect(parseCatalogFollowUp('e nos insumos, mostra os papéis?', [], catalogSeed)).toBeNull();
  });

  it('sem seed: cortesia no meio também é null', () => {
    expect(parseCatalogFollowUp('e no catálogo, por favor, mostra os convites?', storeHistory)).toBeNull();
  });
});

describe('revisor PR #379: trocas PURAS seguem vivas com seed', () => {
  it('"e internamente?" → catálogo', () => {
    expect(parseCatalogFollowUp('e internamente?', [], storeSeed)).toMatchObject({ kind: 'search_list', source: 'catalog', offset: 0 });
  });

  it('"e internamente, por favor?" → catálogo', () => {
    expect(parseCatalogFollowUp('e internamente, por favor?', [], storeSeed)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });

  it('"e nos insumos pfv" → insumos', () => {
    expect(parseCatalogFollowUp('e nos insumos pfv', [], catalogSeed)).toMatchObject({ kind: 'search_list', source: 'supply' });
  });

  it('"e na lojinha por gentileza" → lojinha', () => {
    expect(parseCatalogFollowUp('e na lojinha por gentileza', [], catalogSeed)).toMatchObject({ kind: 'store_list', source: 'store' });
  });

  it('"e no catálogo pfv" → catálogo', () => {
    expect(parseCatalogFollowUp('e no catálogo pfv', [], storeSeed)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });

  it('seed de insumos + "e no catálogo?" → catálogo', () => {
    expect(parseCatalogFollowUp('e no catálogo?', [], supplySeed)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });

  it('mesma fonte segue null: seed da lojinha + "na lojinha?"', () => {
    expect(parseCatalogFollowUp('na lojinha?', [], storeSeed)).toBeNull();
  });
});

describe('revisor PR #379: trocas PURAS na reconstrução SEM seed (mensagem final)', () => {
  it('"e no catálogo, por favor?" após lista da lojinha → catálogo', () => {
    expect(parseCatalogFollowUp('e no catálogo, por favor?', storeHistory)).toMatchObject({ kind: 'search_list', source: 'catalog', offset: 0 });
  });

  it('"e na lojinha pfv" após lista de insumos → lojinha', () => {
    expect(parseCatalogFollowUp('e na lojinha pfv', supplyHistory)).toMatchObject({ kind: 'store_list', source: 'store' });
  });

  it('"e nos insumos?" após lista da lojinha → insumos (sem cortesia)', () => {
    expect(parseCatalogFollowUp('e nos insumos?', storeHistory)).toMatchObject({ kind: 'search_list', source: 'supply' });
  });

  it('"e nos insumos, por favor?" após lista da lojinha → insumos (com cortesia)', () => {
    expect(parseCatalogFollowUp('e nos insumos, por favor?', storeHistory)).toMatchObject({ kind: 'search_list', source: 'supply' });
  });

  it('"e internamente?" após lista da lojinha → catálogo', () => {
    expect(parseCatalogFollowUp('e internamente?', storeHistory)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });

  it('"e internamente, por favor?" após lista da lojinha → catálogo', () => {
    expect(parseCatalogFollowUp('e internamente, por favor?', storeHistory)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });
});

describe('revisor PR #379: trocas intermediárias no histórico usam a detecção pura', () => {
  it('intermediária "e internamente?" move a lista; final "e na lojinha?" troca a partir do catálogo', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e internamente?' },
    ];
    // Intermediária levou a lista ao catálogo; a final troca de volta.
    expect(parseCatalogFollowUp('e na lojinha?', history)).toMatchObject({ kind: 'store_list', source: 'store' });
  });

  it('intermediária com cortesia "e no catálogo, por favor?" move a lista; final "e nos insumos?" → insumos', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e no catálogo, por favor?' },
    ];
    expect(parseCatalogFollowUp('e nos insumos?', history)).toMatchObject({ kind: 'search_list', source: 'supply' });
  });

  it('intermediária NÃO pura não move a lista: "e no catálogo, mostra os convites?" no histórico é ignorada', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e no catálogo, mostra os convites?' },
    ];
    // A lista ativa continua a da lojinha: trocar p/ o catálogo funciona.
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({ kind: 'search_list', source: 'catalog' });
  });
});
