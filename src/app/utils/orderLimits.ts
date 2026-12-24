/** Limites de validação dos pedidos, também protegidos pelas Firestore Rules. */
export const MAX_ORDER_TAGS = 20;

/** Teto único de itens por pedido/orçamento/permuta (Alternativa B, §2.3). */
export const MAX_ORDER_ITEMS = 20;
