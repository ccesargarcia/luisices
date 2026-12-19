/**
 * FAQ determinística da lojinha para o Copiloto.
 *
 * Fluxo validado no código da UI (develop): botão "Fotos em Lote" em
 * StoreProducts.tsx abre BulkStoreProductsDialog ("Publicação em Lote via
 * Fotografias"), com seleção múltipla JPG/PNG/WebP até 8MB, preenchimento
 * em lote de preço/categoria/prazo, Auto-IA opcional e publicação com
 * nome e preço obrigatórios por item.
 *
 * Só pergunta informativa inequívoca responde aqui. Status, erro, ação
 * sobre produtos concretos e intenção mista retornam null (Gemini).
 */

const { normalizeMessage } = require('./deterministicRoutes');

const STORE_HELP_VERSION = 'v1';

const STORE_CONTEXT = /\b(lojinha|loja publica|catalogo publico|vitrine|produtos da loja)\b/;
const INFORMATIONAL = /^(como|onde|qual|quais|o que|me explica|explica|explique)\b|\b(como faco|como funciona|onde publico|como publico|como publicar)\b/;
const BULK_PHOTOS = /\b(em lote|lote|varias fotos|varios produtos|muitas fotos)\b.*\b(fotos?|fotografias|imagens)\b|\b(fotos?|fotografias|imagens)\b.*\b(em lote|lote)\b|\bfotos em lote\b/;
const MIXED_OPERATIONAL = /\b(mostre|mostra|liste|lista|listar|entregas|financeiro|resumo|agenda|atrasados|em producao|quanto falta|quais pedidos|clientes|estoque|precos|publicados|pausados|ocultos)\b/;
const EXCLUDED = /\b(status|erro|falha|falhou|nao funciona|nao funcionou|nao consigo|problema|publica esses|publicar esses|publica esse|apaga|exclui|remove|pausa|oculta|edita|altera|muda o preco)\b/;

function isStoreInformationalQuestion(message = '') {
  const normalized = normalizeMessage(message);
  return Boolean(normalized && normalized.length <= 160
    && STORE_CONTEXT.test(normalized)
    && INFORMATIONAL.test(normalized)
    && !EXCLUDED.test(normalized)
    && !MIXED_OPERATIONAL.test(normalized));
}

function bulkPhotosAnswer() {
  return [
    '**Publicar produtos em lote por fotos na lojinha**',
    '1. Abra **Produtos da Lojinha & Vitrine Online** e toque em **Fotos em Lote**.',
    '2. Toque em **Escolher Fotos** e selecione várias imagens de uma vez (JPG, PNG ou WebP, até 8MB cada).',
    '3. Confira cada card: **nome e preço são obrigatórios**. Com 2 ou mais fotos, a barra **Preenchimento Automático em Lote** aplica o mesmo preço, categoria e prazo a todas.',
    '4. Se a opção **Auto-IA** estiver disponível e marcada, a IA sugere nome/descrição a partir da foto — revise antes de publicar.',
    '5. Toque em **Publicar (N)**. Itens com erro ficam marcados no card para corrigir e tentar de novo, sem republicar os que já entraram.',
  ].join('\n');
}

function matchStoreHelp(message = '') {
  const normalized = normalizeMessage(message);
  if (!isStoreInformationalQuestion(message)) return null;
  if (BULK_PHOTOS.test(normalized)) {
    return { topic: 'bulk_photos', version: STORE_HELP_VERSION, reply: bulkPhotosAnswer() };
  }
  return null;
}

module.exports = { matchStoreHelp, isStoreInformationalQuestion, STORE_HELP_VERSION };
