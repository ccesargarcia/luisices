import { describe, expect, it } from 'vitest';
import type { Order } from '@/app/types';
import {
  ALL_ORDER_TAGS_FILTER_VALUE,
  getOrderTagFilterValue,
  getUniqueOrderTags,
  orderMatchesTag,
} from '@/app/utils/orderTagFilters';

const makeOrder = (id: string, tags: Order['tags']): Order => ({
  id,
  customerName: 'Cliente',
  customerPhone: '',
  productName: 'Produto',
  quantity: 1,
  price: 10,
  status: 'pending',
  deliveryDate: '2026-12-01',
  createdAt: '2026-12-01T12:00:00.000Z',
  tags,
  userId: 'owner',
});

describe('filtro de tags da agenda', () => {
  it('lista tags únicas sem diferenciar espaços e maiúsculas', () => {
    const orders = [
      makeOrder('1', [{ name: '  Urgente ', color: 'red' }]),
      makeOrder('2', [{ name: 'urgente', color: 'blue' }, { name: 'Presente', color: 'green' }]),
    ];

    expect(getUniqueOrderTags(orders).map((tag) => tag.name)).toEqual(['Presente', 'Urgente']);
  });

  it('filtra pedidos pela tag selecionada e mantém todos no modo sem filtro', () => {
    const taggedOrder = makeOrder('1', [{ name: 'Produção', color: 'green' }]);
    const untaggedOrder = makeOrder('2', null);

    const productionFilter = getOrderTagFilterValue('produção');
    expect(orderMatchesTag(taggedOrder, productionFilter)).toBe(true);
    expect(orderMatchesTag(untaggedOrder, productionFilter)).toBe(false);
    expect(orderMatchesTag(untaggedOrder, ALL_ORDER_TAGS_FILTER_VALUE)).toBe(true);
  });

  it('permite filtrar uma tag chamada "all" sem colidir com Todas as tags', () => {
    const allNamedTagOrder = makeOrder('1', [{ name: 'all', color: 'green' }]);
    const otherOrder = makeOrder('2', [{ name: 'Produção', color: 'blue' }]);
    const allNamedTagFilter = getOrderTagFilterValue('all');

    expect(allNamedTagFilter).not.toBe(ALL_ORDER_TAGS_FILTER_VALUE);
    expect(orderMatchesTag(allNamedTagOrder, allNamedTagFilter)).toBe(true);
    expect(orderMatchesTag(otherOrder, allNamedTagFilter)).toBe(false);
    expect(orderMatchesTag(otherOrder, ALL_ORDER_TAGS_FILTER_VALUE)).toBe(true);
  });
});
