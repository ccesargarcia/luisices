/**
 * REGRESSÕES DA REVISÃO INTERNA — CONFERÊNCIA DO RECONHECEDOR
 * ESTRUTURAL DE SELEÇÃO (PR #377, fase 3A).
 *
 * Arquivo nascido como os ataques do revisor independente sobre
 * matchSelectionOrdinal (dynamicCatalogQueries.js) depois da troca
 * da enumeração de regexes pela gramática por tokens. Três blocos:
 * (A) varredura positiva das combinações da gramática; (B) guardas
 * negativas (frase que não é seleção continua null); (C) formas
 * naturais que a passada confirmou como achado: o reconhecedor era
 * sólido dentro da gramática declarada, mas quatro conjuntos de
 * vocabulário natural ficavam fora dos papéis — o substantivo
 * composto "opção número"/"item número", a abreviação "nº", a
 * locução "vai na" e o sufixo de cortesia "por favor". A correção
 * estendeu o vocabulário da gramática nesses conjuntos fechados,
 * sem mexer na estrutura nem afrouxar as guardas. Incorporado à
 * suíte permanente de regressões da revisão interna, ao lado de
 * copilot-fase3a-auditoria-revisor.test.ts,
 * copilot-fase3a-revisao2-regressoes.test.ts e
 * copilot-fase3a-revisor-final.test.ts — nenhum teste pode ser
 * apagado sem reabrir o achado correspondente.
 */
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
const seed5 = {
  kind: 'ambiguous',
  candidates: ['a', 'b', 'c', 'd', 'e'].map((suf, i) => ({
    source: 'catalog', id: `prod-${i + 1}`, name: `produto ${suf}`,
  })),
  nameQuery: 'produto',
  scope: 'auto',
};

const sel = (msg: string, seed: any = seed2) => parseCatalogFollowUp(msg, [], seed);

// ---------------------------------------------------------------------------
// A) VARREDURA POSITIVA — combinações da gramática que devem selecionar.
// ---------------------------------------------------------------------------
describe('revisor-estrutural A: varredura positiva de ordinais e verbos', () => {
  it('A1 ordinais 1ª–5ª com artigo, seed de 5', () => {
    expect(sel('a primeira', seed5)).toMatchObject({ itemId: 'prod-1' });
    expect(sel('a segunda', seed5)).toMatchObject({ itemId: 'prod-2' });
    expect(sel('a terceira', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('a quarta', seed5)).toMatchObject({ itemId: 'prod-4' });
    expect(sel('a quinta', seed5)).toMatchObject({ itemId: 'prod-5' });
  });

  it('A2 ordinais masculinos com artigo "o"', () => {
    expect(sel('o primeiro', seed5)).toMatchObject({ itemId: 'prod-1' });
    expect(sel('o terceiro', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('o primeiro item', seed5)).toMatchObject({ itemId: 'prod-1' });
  });

  it('A3 frases verbais de duas palavras', () => {
    expect(sel('vai de segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('fica com a terceira', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('me da a segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('da me a segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('vai de 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('fica com o 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('A4 verbos simples × substantivo × dígito/ordinal', () => {
    expect(sel('quero a 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('pego a terceira opção', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('prefiro o primeiro', seed5)).toMatchObject({ itemId: 'prod-1' });
    expect(sel('escolho a segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('quero o item 3', seed5)).toMatchObject({ itemId: 'prod-3' });
  });

  it('A5 substantivo + dígito e substantivo + cardinal por extenso', () => {
    expect(sel('item 3', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('o item 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('item dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('número um')).toMatchObject({ itemId: 'prod-caixa-kraft' });
    expect(sel('a número dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('quero a opção dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('A6 dígito com ª/º e dígito puro', () => {
    expect(sel('a 3ª', seed5)).toMatchObject({ itemId: 'prod-3' });
    expect(sel('2ª opção')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('1ª opção', seed5)).toMatchObject({ itemId: 'prod-1' });
    expect(sel('1', seed5)).toMatchObject({ itemId: 'prod-1' });
    expect(sel('2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('A7 "outra" com exatamente 2 candidatos seleciona a 2ª', () => {
    expect(sel('a outra')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('quero a outra')).toMatchObject({ itemId: 'prod-caixa-branca' });
    expect(sel('quero a outra opção')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });
});

// ---------------------------------------------------------------------------
// B) GUARDAS NEGATIVAS — não podem virar seleção.
// ---------------------------------------------------------------------------
describe('revisor-estrutural B: guardas negativas', () => {
  it('B1 cardinal por extenso SEM substantivo não é seleção (ambíguo por desenho)', () => {
    expect(sel('dois')).toBeNull();
    expect(sel('quero dois')).toBeNull();
    expect(sel('quero um')).toBeNull();
  });

  it('B2 "outra" com mais de 2 candidatos é ambígua → null', () => {
    expect(sel('a outra', seed5)).toBeNull();
  });

  it('B3 dois valores ou dois substantivos degenerados → null', () => {
    expect(sel('a segunda e a terceira')).toBeNull();
    expect(sel('2 3', seed5)).toBeNull();
    expect(sel('opção opção 2')).toBeNull();
  });

  it('B4 complemento depois da seleção → null', () => {
    expect(sel('quero o item 2 da lista', seed5)).toBeNull();
    expect(sel('quero a segunda opção da lista')).toBeNull();
  });

  it('B5 fora da gramática/faixa → null', () => {
    expect(sel('opção 6', seed5)).toBeNull();
    expect(sel('a sexta opção', seed5)).toBeNull();
    expect(sel('quero a segunda caixa')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// C) FORMAS NATURAIS SUSPEITAS — expectativa: seleção determinística.
//    Falha aqui = achado confirmado desta passada.
// ---------------------------------------------------------------------------
describe('revisor-estrutural C: formas naturais sob suspeita', () => {
  it('C1 "opção número 2" (dois substantivos da mesma família) seleciona', () => {
    expect(sel('opção número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C2 "a opção número 2" seleciona', () => {
    expect(sel('a opção número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C3 "quero a opção número dois" seleciona', () => {
    expect(sel('quero a opção número dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C4 "nº 2" (abreviação de número) seleciona', () => {
    expect(sel('nº 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C5 "n 2" (substantivo n solto) seleciona', () => {
    expect(sel('n 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C6 "vai na segunda" (verbo + "na") seleciona', () => {
    expect(sel('vai na segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C7 "vai na 2" seleciona', () => {
    expect(sel('vai na 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C8 "dá-me a segunda" (verbo com hífen) seleciona', () => {
    expect(sel('dá-me a segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C9 "a segunda por favor" (sufixo de cortesia) seleciona', () => {
    expect(sel('a segunda por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('C10 "quero a segunda, por favor" seleciona', () => {
    expect(sel('quero a segunda, por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });
});
