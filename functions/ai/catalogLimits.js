/**
 * Tetos de leitura das fontes de catálogo do Copiloto/MCP — fonte ÚNICA.
 *
 * Cada constante tem um DONO (quem aplica o limite na query/executor) e
 * consumidores que comparam o retorno contra o mesmo teto para detectar
 * truncamento. Antes deste módulo, os valores viviam duplicados entre
 * repositories.js, catalogTools.js, tools.js e o fetchCatalogCandidates
 * de handlers.js: se um lado mudasse e o outro não, a detecção de
 * truncamento dessincronizava em silêncio e a rota voltava a concluir
 * sobre amostra cortada (a classe de bug das regressões do PR #377).
 * Mudou o limite na query? Muda aqui — e todos os consumidores veem.
 */

// Janela BRUTA de listProducts (catalogTools): a coleção inteira é lida
// com este limit ANTES do filtro de visibilidade/escopo.
const CATALOG_PRODUCTS_RAW_LIMIT = 500;

// Teto de fatia das listas internas (produtos, insumos e modelos): o
// executor corta o retorno neste tamanho e o handler pede/detecta
// truncamento contra ele.
const CATALOG_LIST_LIMIT = 100;

// Janela BRUTA de getSuppliesWithMeta (repositories) por perfil:
// admin/precificação leem a coleção inteira; proprietário lê a própria
// fatia (where userId) — os dois limites são da query, antes do filtro
// de active/escopo em memória.
const SUPPLIES_RAW_LIMIT_PRIVILEGED = 100;
const SUPPLIES_RAW_LIMIT_OWNER = 50;

// Janela BRUTA de getStoreProductsWithMeta (repositories) e teto de
// fatia de listStoreProducts (catalogTools): a vitrine lê no máximo
// este tanto de documentos por consulta.
const STORE_PRODUCTS_RAW_LIMIT = 50;

// Limite padrão da query de getPricingRecipesWithMeta (repositories)
// quando o chamador não pede um limite explícito.
const PRICING_RECIPES_DEFAULT_LIMIT = 50;

module.exports = {
  CATALOG_PRODUCTS_RAW_LIMIT,
  CATALOG_LIST_LIMIT,
  SUPPLIES_RAW_LIMIT_PRIVILEGED,
  SUPPLIES_RAW_LIMIT_OWNER,
  STORE_PRODUCTS_RAW_LIMIT,
  PRICING_RECIPES_DEFAULT_LIMIT,
};
