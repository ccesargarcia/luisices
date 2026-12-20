// =====================================================================
// REGRESSÕES DA REVISÃO INTERNA — CONFERÊNCIA FINAL DO CLUSTER LÉXICO
// (PR #377, fase 3A). Revisor independente, passada sobre o fechamento
// do bloco M: locução "vai no", verbos "vou"/"manda", contrações
// "na"/"no" como artigo e cortesias "por gentileza"/"pfv" (só no fim,
// uma vez). NÃO APAGAR TESTES DESTA SUÍTE.
//
// Bloco N1 confirma o bloco M em combinações NÃO testadas na passada
// original (locução nova × dígito, verbo novo × artigo "no", extensões
// empilhadas). Bloco N2 são as guardas: as extensões novas não podem
// virar seleção com item no lugar do ordinal, nem aceitar cortesia
// duplicada/mal posicionada. Bloco N3 registra como null ACEITO três
// construções de cauda longa avaliadas e descartadas nesta passada —
// "vou de segunda" (exigiria "de" como ligação genérica fora da
// locução "vai de"), "manda ver a segunda" ("manda ver" é gíria de
// incentivo, não verbo de escolha) e "quero ir de segunda"
// (perífrase): nenhuma é vocabulário da família gramatical da
// seleção; aceitá-las abriria superfície de falso positivo.
// =====================================================================
import { describe, expect, it } from 'vitest';

const { parseCatalogFollowUp } = require('../../../functions/ai/dynamicCatalogQueries');

const seed2 = {
  kind: 'ambiguous',
  candidates: [
    { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
    { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
  ],
  nameQuery: 'caixa',
  scope: 'auto',
};

const sel = (msg: string) => parseCatalogFollowUp(msg, [], seed2);
const picked = (msg: string) => sel(msg)?.itemName ?? null;
const BRANCA = 'caixa branca 20x20';

// ---------------------------------------------------------------------------
// N1) BLOCO M EM COMBINAÇÕES NOVAS — tudo seleciona o 2º candidato.
// ---------------------------------------------------------------------------
describe('revisor-lexico-final N1: bloco M combinado seleciona', () => {
  it('N1a "vai no 2" (locução masculina + dígito)', () => {
    expect(picked('vai no 2')).toBe(BRANCA);
  });
  it('N1b "vou no segundo" / "vou no 2" (verbo vou + artigo no)', () => {
    expect(picked('vou no segundo')).toBe(BRANCA);
    expect(picked('vou no 2')).toBe(BRANCA);
  });
  it('N1c "manda no segundo" / "manda na 2" (verbo manda + contrações)', () => {
    expect(picked('manda no segundo')).toBe(BRANCA);
    expect(picked('manda na 2')).toBe(BRANCA);
  });
  it('N1d "vai no segundo por gentileza" / "vai no segundo pfv" (locução + cortesias novas)', () => {
    expect(picked('vai no segundo por gentileza')).toBe(BRANCA);
    expect(picked('vai no segundo pfv')).toBe(BRANCA);
  });
  it('N1e "vou na segunda por favor" / "manda a segunda por gentileza" (verbo novo + cortesia)', () => {
    expect(picked('vou na segunda por favor')).toBe(BRANCA);
    expect(picked('manda a segunda por gentileza')).toBe(BRANCA);
  });
  it('N1f "a 2ª pfv" / "segunda pfv" / "2 pfv" (pfv após dígito e ordinal puro)', () => {
    expect(picked('a 2ª pfv')).toBe(BRANCA);
    expect(picked('segunda pfv')).toBe(BRANCA);
    expect(picked('2 pfv')).toBe(BRANCA);
  });
  it('N1g "opção nº 2 por gentileza" / "item número dois pfv" (composto + cortesia nova)', () => {
    expect(picked('opção nº 2 por gentileza')).toBe(BRANCA);
    expect(picked('item número dois pfv')).toBe(BRANCA);
  });
  it('N1h "quero o nº 2" / "o nº dois" / "pego no segundo" (nº e artigo no soltos)', () => {
    expect(picked('quero o nº 2')).toBe(BRANCA);
    expect(picked('o nº dois')).toBe(BRANCA);
    expect(picked('pego no segundo')).toBe(BRANCA);
  });
});

// ---------------------------------------------------------------------------
// N2) GUARDAS DAS EXTENSÕES NOVAS — nada disto pode virar seleção.
// ---------------------------------------------------------------------------
describe('revisor-lexico-final N2: extensões novas sem falso positivo', () => {
  it('N2a verbos novos com ITEM em vez de seleção → null', () => {
    expect(sel('manda a caixa')).toBeNull();
    expect(sel('vou na caixa')).toBeNull();
    expect(sel('manda a caixa kraft')).toBeNull();
  });
  it('N2b "vai no" fora de seleção → null', () => {
    expect(sel('vai no banheiro')).toBeNull();
    expect(sel('vai no catalogo')).toBeNull();
  });
  it('N2c verbo novo + ordinal + complemento → null', () => {
    expect(sel('manda a segunda caixa')).toBeNull();
    expect(sel('manda a segunda opção e a terceira')).toBeNull();
    expect(sel('vai no segundo item da lista')).toBeNull();
  });
  it('N2d cortesia duplicada ou empilhada → null (uma só, e só no fim)', () => {
    expect(sel('a segunda por gentileza pfv')).toBeNull();
    expect(sel('a segunda por favor por gentileza')).toBeNull();
    expect(sel('a segunda pfv pfv')).toBeNull();
  });
  it('N2e cortesia mal posicionada ou incompleta → null', () => {
    expect(sel('por gentileza a segunda')).toBeNull();
    expect(sel('pfv a segunda')).toBeNull();
    expect(sel('quero por gentileza a segunda')).toBeNull();
    expect(sel('a segunda por')).toBeNull();
    expect(sel('a segunda gentileza')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// N3) CAUDA LONGA AVALIADA E DESCARTADA — null é o comportamento
//     aceito e travado aqui (ver cabeçalho do arquivo).
// ---------------------------------------------------------------------------
describe('revisor-lexico-final N3: construções fora da família → null aceito', () => {
  it('N3 "vou de segunda" / "manda ver a segunda" / "quero ir de segunda" → null', () => {
    expect(sel('vou de segunda')).toBeNull();
    expect(sel('manda ver a segunda')).toBeNull();
    expect(sel('quero ir de segunda')).toBeNull();
  });
});
