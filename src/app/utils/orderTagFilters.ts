import type { Order, Tag } from '../types';

export const normalizeOrderTagName = (name: string) => name.trim().toLocaleLowerCase('pt-BR');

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
  return selectedTag === 'all' || order.tags?.some(
    (tag) => normalizeOrderTagName(tag.name) === selectedTag
  ) === true;
}
