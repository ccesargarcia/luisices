/**
 * Carga do vínculo reverso da lojinha (`catalogOrders.convertedOrderId`)
 * usada pelo gate fail-closed dos avisos de WhatsApp no modal do pedido.
 *
 * A carga é PAGINADA: as páginas são buscadas em sequência até esgotar
 * os resultados, para que o estado `ready` signifique "conjunto
 * COMPLETO", mesmo em tenants com mais pedidos convertidos do que cabe
 * em uma única página. Qualquer falha no meio da paginação (inclusive
 * numa página posterior) resulta em `error` — NUNCA em `ready` com um
 * conjunto parcial — e `permission-denied` resulta em `denied`,
 * distinguível de um `ready` com conjunto legitimamente vazio.
 *
 * Estados possíveis:
 * - `loading`: carga ainda não concluída (estado inicial);
 * - `denied`: sem permissão de leitura da lojinha;
 * - `ready`: conjunto completo carregado (pode ser vazio);
 * - `error`: qualquer outra falha, em qualquer página.
 *
 * Em todos os estados diferentes de `ready`, o conjunto retornado é
 * vazio: nenhum consumidor deve tratar um conjunto parcial como válido.
 */
export type ConvertedCatalogOrderIdsLoadState = 'loading' | 'denied' | 'ready' | 'error';

/** Tamanho de cada página da consulta de vínculos convertidos. */
export const CONVERTED_CATALOG_ORDER_IDS_PAGE_SIZE = 500;

/** Limite defensivo de páginas por carga (evita loop infinito se o cursor não avançar). */
const MAX_CONVERTED_CATALOG_ORDER_IDS_PAGES = 10000;

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

export interface ConvertedCatalogOrderIdsPage {
  /** Ids de pedidos de produção convertidos encontrados nesta página. */
  convertedOrderIds: Iterable<unknown>;
  /** Cursor opaco da próxima página; `null`/`undefined` = resultados esgotados. */
  nextCursor: unknown;
}

/**
 * Busca UMA página do vínculo reverso. `cursor` é `null` na primeira
 * página e, nas seguintes, exatamente o `nextCursor` retornado pela
 * página anterior (valor opaco para esta função — ex.: o último
 * documento da página no Firestore).
 */
export type FetchConvertedCatalogOrderIdsPage = (
  cursor: unknown,
) => Promise<ConvertedCatalogOrderIdsPage>;

export interface ConvertedCatalogOrderIdsLoadResult {
  state: Exclude<ConvertedCatalogOrderIdsLoadState, 'loading'>;
  ids: ReadonlySet<string>;
}

/** Reconhece o erro de permissão negada do Firestore (código ou mensagem). */
export function isCatalogPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; message?: unknown };
  if (candidate.code === 'permission-denied') return true;
  return typeof candidate.message === 'string'
    && candidate.message.includes('insufficient permissions');
}

/**
 * Carrega o conjunto COMPLETO de ids convertidos, página a página.
 * Só resolve `ready` quando uma página sinaliza o fim dos resultados;
 * qualquer erro — na primeira página ou no meio da paginação — resolve
 * `denied` (permissão) ou `error` (demais falhas), sempre com o conjunto
 * vazio, para nenhum consumidor usar um resultado parcial.
 */
export async function loadAllConvertedCatalogOrderIds(
  fetchPage: FetchConvertedCatalogOrderIdsPage,
): Promise<ConvertedCatalogOrderIdsLoadResult> {
  const ids = new Set<string>();
  let cursor: unknown = null;
  try {
    for (let pageIndex = 0; pageIndex < MAX_CONVERTED_CATALOG_ORDER_IDS_PAGES; pageIndex += 1) {
      const page = await fetchPage(cursor);
      for (const value of page.convertedOrderIds) {
        if (typeof value === 'string' && value) ids.add(value);
      }
      const nextCursor = page.nextCursor ?? null;
      if (nextCursor === null) {
        return { state: 'ready', ids };
      }
      if (nextCursor === cursor) {
        throw new Error('Paginação do vínculo reverso da lojinha não avançou de página.');
      }
      cursor = nextCursor;
    }
    throw new Error('Paginação do vínculo reverso da lojinha excedeu o limite de páginas.');
  } catch (err) {
    return {
      state: isCatalogPermissionDeniedError(err) ? 'denied' : 'error',
      ids: EMPTY_IDS,
    };
  }
}
