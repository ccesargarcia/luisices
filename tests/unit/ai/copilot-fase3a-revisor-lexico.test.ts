/**
 * REGRESSÕES DA REVISÃO INTERNA — CONFERÊNCIA DAS EXTENSÕES LÉXICAS
 * DA SELEÇÃO E CLUSTER LÉXICO FINAL (PR #377, fase 3A).
 *
 * Arquivo nascido como os ataques do revisor independente sobre as
 * extensões léxicas de matchSelectionOrdinal (dynamicCatalogQueries.js):
 * os 4 clusters da rodada anterior (substantivo composto de lista
 * fechada, nº/n° → n, "vai na", cortesia final única) testados com
 * combinações novas e tentativas de falso positivo — blocos D–H,
 * expectativa firme (positiva ou negativa), todos sustentados. O
 * bloco M reuniu as variações naturais marginais que escapavam da
 * gramática por vocabulário, confirmadas como o cluster léxico
 * final da seleção: a locução "vai no" (contrapartida masculina de
 * "vai na"), os verbos de escolha "vou" e "manda" (com as
 * contrações "na"/"no" no papel de artigo), e as cortesias finais
 * "por gentileza" e "pfv" — conjuntos fechados, documentados no
 * comentário da gramática no código. A correção fechou o bloco M
 * sem afrouxar nenhuma guarda dos blocos D–H. Incorporado à suíte
 * permanente de regressões da revisão interna, ao lado de
 * copilot-fase3a-auditoria-revisor.test.ts,
 * copilot-fase3a-revisao2-regressoes.test.ts,
 * copilot-fase3a-revisor-final.test.ts e
 * copilot-fase3a-revisor-estrutural.test.ts — nenhum teste pode ser
 * apagado; regressão que voltar a falhar é bug, não ruído.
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
// D) COMPOSTOS FORA DA LISTA FECHADA — dois substantivos que não formam
//    o composto permitido continuam rejeitados.
// ---------------------------------------------------------------------------
describe('revisor-lexico D: compostos fora da lista fechada → null', () => {
  it('D1 "opção item 2" → null', () => {
    expect(sel('opção item 2')).toBeNull();
  });

  it('D2 "número número 2" → null', () => {
    expect(sel('número número 2')).toBeNull();
  });

  it('D3 "número opção 2" (composto invertido) → null', () => {
    expect(sel('número opção 2')).toBeNull();
  });

  it('D4 "opção número item 2" (composto + terceiro substantivo) → null', () => {
    expect(sel('opção número item 2')).toBeNull();
  });

  it('D5 "n número 2" (n solto não compõe com número) → null', () => {
    expect(sel('n número 2')).toBeNull();
  });

  it('D6 "opção nº número 2" (composto + número extra) → null', () => {
    expect(sel('opção nº número 2')).toBeNull();
  });

  it('D7 "opção número" sem valor → null', () => {
    expect(sel('opção número')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// E) "VAI NA" — locução de escolha não pode capturar item nem virar
//    seleção com complemento; combinações naturais dela selecionam.
// ---------------------------------------------------------------------------
describe('revisor-lexico E: vai na — abusos e combinações', () => {
  it('E1 "vai na caixa kraft" (item, não seleção) NÃO seleciona', () => {
    expect(sel('vai na caixa kraft')).toBeNull();
  });

  it('E2 "vai na segunda caixa" (seleção + nome de item) → null', () => {
    expect(sel('vai na segunda caixa')).toBeNull();
  });

  it('E3 "vai na opção 2" seleciona', () => {
    expect(sel('vai na opção 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('E4 "vai na número 2" seleciona', () => {
    expect(sel('vai na número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('E5 "vai na outra" com 2 candidatos seleciona a 2ª', () => {
    expect(sel('vai na outra')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('E6 "vai na segunda por favor" seleciona (locução + cortesia)', () => {
    expect(sel('vai na segunda por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });
});

// ---------------------------------------------------------------------------
// F) CORTESIA FORA DO FIM — "por favor" só é consumido uma vez e só no
//    fim; em qualquer outra posição a frase é rejeitada.
// ---------------------------------------------------------------------------
describe('revisor-lexico F: cortesia fora da posição final → null', () => {
  it('F1 "por favor a segunda" (cortesia no início) → null', () => {
    expect(sel('por favor a segunda')).toBeNull();
  });

  it('F2 "a segunda por favor por favor" (cortesia dobrada) → null', () => {
    expect(sel('a segunda por favor por favor')).toBeNull();
  });

  it('F3 "quero por favor a segunda" (cortesia no meio) → null', () => {
    expect(sel('quero por favor a segunda')).toBeNull();
  });

  it('F4 "por favor" sozinho → null', () => {
    expect(sel('por favor')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// G) "nº" FORA DE SELEÇÃO — a abreviação não pode transformar pergunta
//    ou referência sem valor em seleção; dentro da seleção, funciona.
// ---------------------------------------------------------------------------
describe('revisor-lexico G: nº dentro e fora de seleção', () => {
  it('G1 "nº" sozinho (sem valor) → null', () => {
    expect(sel('nº')).toBeNull();
  });

  it('G2 "o nº da caixa é qual?" (pergunta com nº) NÃO seleciona', () => {
    expect(sel('o nº da caixa é qual?')).toBeNull();
  });

  it('G3 "quero o nº 2" seleciona', () => {
    expect(sel('quero o nº 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('G4 "opção n° 2" (variante com sinal de grau) seleciona', () => {
    expect(sel('opção n° 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('G5 "nº dois" (abreviação + cardinal por extenso) seleciona', () => {
    expect(sel('nº dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('G6 "nº 2 por favor" (abreviação + cortesia) seleciona', () => {
    expect(sel('nº 2 por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });
});

// ---------------------------------------------------------------------------
// H) COMBINAÇÕES NOVAS DAS EXTENSÕES — tudo junto tem que selecionar;
//    complemento depois continua rejeitado.
// ---------------------------------------------------------------------------
describe('revisor-lexico H: combinações das extensões', () => {
  it('H1 "quero a opção nº 2" (verbo + composto com abreviação)', () => {
    expect(sel('quero a opção nº 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H2 "item número dois" (composto + cardinal por extenso)', () => {
    expect(sel('item número dois')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H3 "opção número 2 por favor" (composto + cortesia)', () => {
    expect(sel('opção número 2 por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H4 "fica com a opção número 2" (frase verbal + composto)', () => {
    expect(sel('fica com a opção número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H5 "vai na opção número 2" (locução + composto)', () => {
    expect(sel('vai na opção número 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H6 "escolho o item número 3" com seed de 5', () => {
    expect(sel('escolho o item número 3', seed5)).toMatchObject({ itemId: 'prod-3' });
  });

  it('H7 "item nº 2" (composto item + abreviação)', () => {
    expect(sel('item nº 2')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H8 "vai na opção número dois por favor" (todas as extensões juntas)', () => {
    expect(sel('vai na opção número dois por favor')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('H9 "a opção número 2 é a branca" (complemento depois) → null', () => {
    expect(sel('a opção número 2 é a branca')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// M) MARGINAIS SOB SUSPEITA — formas naturais que um usuário real pode
//    digitar respondendo ao esclarecimento. Expectativa: seleção.
//    Falha = achado da mesma família P3, porém MARGINAL — reportado
//    separadamente no veredito.
// ---------------------------------------------------------------------------
describe('revisor-lexico M: variações marginais sob suspeita', () => {
  it('M1 "vai no segundo" (locução com "no", seed masculino)', () => {
    expect(sel('vai no segundo', seed5)).toMatchObject({ itemId: 'prod-2' });
    expect(sel('vai no 2', seed5)).toMatchObject({ itemId: 'prod-2' });
  });

  it('M2 "vou na segunda" (verbo vou)', () => {
    expect(sel('vou na segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('M3 "manda a segunda" (verbo manda)', () => {
    expect(sel('manda a segunda')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('M4 "a segunda por gentileza" (cortesia alternativa)', () => {
    expect(sel('a segunda por gentileza')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });

  it('M5 "a segunda pfv" (abreviação de chat da cortesia)', () => {
    expect(sel('a segunda pfv')).toMatchObject({ itemId: 'prod-caixa-branca' });
  });
});
