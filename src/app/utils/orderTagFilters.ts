import type { Order, Tag } from '../types';

export const ALL_ORDER_TAGS_FILTER_VALUE = 'all';

export const normalizeOrderTagName = (name: string) => name.trim().toLocaleLowerCase('pt-BR');

export const getOrderTagFilterValue = (name: string) =>
  `tag:${encodeURIComponent(normalizeOrderTagName(name))}`;

export function getUniqueOrderTags(orders: Order[]): Tag[] {
  const tagsByName = new Map<string, Tag>();
  orders.forEach((order) => {
    order.tags?.forEach((tag) => {
      const name = tag.name.trim();
      const normalizedName = normalizeOrderTagName(name);
      if (name && !tagsByName.has(normalizedName)) {
        tagsByName.set(normalizedName, { ...tag, name });
      }
    });
  });
  return Array.from(tagsByName.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function orderMatchesTag(order: Order, selectedTag: string): boolean {
  return selectedTag === ALL_ORDER_TAGS_FILTER_VALUE || order.tags?.some(
    (tag) => getOrderTagFilterValue(tag.name) === selectedTag
  ) === true;
}
