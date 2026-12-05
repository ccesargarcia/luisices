import { describe, expect, it } from 'vitest';
import type { Order } from '@/app/types';
import { getUniqueOrderTags, orderMatchesTag } from '@/app/utils/orderTagFilters';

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

    expect(orderMatchesTag(taggedOrder, 'produção')).toBe(true);
    expect(orderMatchesTag(untaggedOrder, 'produção')).toBe(false);
    expect(orderMatchesTag(untaggedOrder, 'all')).toBe(true);
  });
});
