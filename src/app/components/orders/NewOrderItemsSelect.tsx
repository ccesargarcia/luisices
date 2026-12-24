import React from 'react';
import { Product } from '../../types';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Checkbox } from '../ui/checkbox';
import { Plus, Trash2, BookOpen, Gift } from 'lucide-react';
import type { ProductItem } from './OrderEditForm';
import { parseDecimalMoneyInput } from '../../utils/parseDecimalMoneyInput';
import { MAX_ORDER_ITEMS } from '../../utils/orderLimits';
import { formatDecimalMoneyInput } from '../../utils/formatDecimalMoneyInput';

interface NewOrderItemsSelectProps {
  products: ProductItem[];
  onProductsChange: (
    updater: ProductItem[] | ((prev: ProductItem[]) => ProductItem[])
  ) => void;
  catalogProducts: Product[];
  catalogSearch: string;
  onCatalogSearchChange: (search: string) => void;
  catalogOpenIdx: number | null;
  onCatalogOpenIdxChange: (idx: number | null) => void;
  totalPrice: number;
  formatCurrency: (v: number) => string;
}

export function NewOrderItemsSelect({
  products,
  onProductsChange,
  catalogProducts,
  catalogSearch,
  onCatalogSearchChange,
  catalogOpenIdx,
  onCatalogOpenIdxChange,
  totalPrice,
  formatCurrency,
}: NewOrderItemsSelectProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center justify-between gap-2 w-full">
          <Label>Produtos *</Label>
          <span
            className={
              products.length >= MAX_ORDER_ITEMS
                ? 'text-xs text-amber-600 dark:text-amber-400 font-medium'
                : 'text-xs text-muted-foreground'
            }
          >
            {products.length}/{MAX_ORDER_ITEMS} itens (máx. {MAX_ORDER_ITEMS})
          </span>
        </div>
      </div>

      <div className="overflow-x-auto -mx-1 px-1">
        {/* Sem largura mínima fixa: a grade é fluida (nome em 1fr) e precisa
            caber inteira nas larguras móveis (360–430px) sem rolar de lado
            nem cortar a última coluna. Com a largura mínima de 320px que
            havia aqui, qualquer contêiner mais estreito que isso (gaveta com
            paddings) empurrava as colunas para fora da área visível. */}
        <div className="w-full space-y-2">
          {/* header das colunas */}
          <div className="grid grid-cols-[36px_1fr_56px_96px_36px] gap-2 px-1">
            <span />
            <span className="text-xs text-muted-foreground">Produto</span>
            <span className="text-xs text-muted-foreground text-center">Qtd</span>
            <span className="text-xs text-muted-foreground text-right">Valor unit.</span>
            <span />
          </div>

          <div className="space-y-2">
            {products.map((item, idx) => {
              const unitPrice = parseDecimalMoneyInput(item.unitPrice);
              const sub = (parseFloat(item.quantity) || 0) * (unitPrice ?? 0);
              return (
                <div key={idx} className="space-y-0.5">
                  <div className="grid grid-cols-[36px_1fr_56px_96px_36px] gap-2 items-center">
                    <Popover
                      open={catalogOpenIdx === idx}
                      onOpenChange={(v) => {
                        onCatalogOpenIdxChange(v ? idx : null);
                        if (v) onCatalogSearchChange('');
                      }}
                    >
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-9"
                          title="Selecionar produto"
                        >
                          <BookOpen className="size-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-64 p-2" align="start">
                        <Input
                          placeholder="Buscar produto..."
                          value={catalogSearch}
                          onChange={(e) => onCatalogSearchChange(e.target.value)}
                          className="h-8 text-sm mb-2"
                          autoFocus
                        />
                        <div
                          className="max-h-48 overflow-y-auto space-y-0.5 custom-scrollbar overscroll-contain"
                          onWheel={(e) => e.stopPropagation()}
                          onTouchMove={(e) => e.stopPropagation()}
                        >
                          {catalogProducts
                            .filter(
                              (p) =>
                                !catalogSearch ||
                                p.name.toLowerCase().includes(catalogSearch.toLowerCase())
                            )
                            .map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                className="w-full flex items-center justify-between px-2 py-1.5 rounded hover:bg-muted text-sm text-left"
                                onClick={() => {
                                  onProductsChange((prev) =>
                                    prev.map((item, i) => {
                                      if (i !== idx) return item;
                                      // Brinde não tem valor monetário: trocar o
                                      // produto só muda o nome, nunca grava preço.
                                      if (item.isGift) {
                                        return { ...item, name: p.name, unitPrice: '0,00' };
                                      }
                                      // Reselecionar o mesmo preço preserva a
                                      // string atual (ex.: '89.9'): trocar só o
                                      // nome é edição descritiva, como digitar.
                                      const currentUnitPrice = parseDecimalMoneyInput(item.unitPrice);
                                      const unitPrice =
                                        currentUnitPrice !== null && currentUnitPrice === p.unitPrice
                                          ? item.unitPrice
                                          : formatDecimalMoneyInput(p.unitPrice);
                                      return { ...item, name: p.name, unitPrice };
                                    })
                                  );
                                  onCatalogOpenIdxChange(null);
                                }}
                              >
                                <span className="truncate">{p.name}</span>
                                <span className="text-xs text-muted-foreground ml-2 flex-shrink-0">
                                  {formatCurrency(p.unitPrice)}
                                </span>
                              </button>
                            ))}
                          {catalogProducts.filter(
                            (p) =>
                              !catalogSearch ||
                              p.name.toLowerCase().includes(catalogSearch.toLowerCase())
                          ).length === 0 && (
                            <p className="text-xs text-muted-foreground text-center py-2">
                              Nenhum produto encontrado
                            </p>
                          )}
                        </div>
                      </PopoverContent>
                    </Popover>

                    <Input
                      placeholder={`Produto ${idx + 1}`}
                      value={item.name}
                      onChange={(e) =>
                        onProductsChange((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, name: e.target.value } : p))
                        )
                      }
                      required={idx === 0}
                    />
                    <Input
                      type="number"
                      min="1"
                      value={item.quantity}
                      onChange={(e) =>
                        onProductsChange((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, quantity: e.target.value } : p))
                        )
                      }
                      className="text-center px-1"
                      required={idx === 0}
                    />
                    <Input
                      type="text"
                      inputMode="decimal"
                      placeholder="0,00"
                      value={item.isGift ? '0,00' : item.unitPrice}
                      disabled={Boolean(item.isGift)}
                      onChange={(e) => {
                        const value = e.target.value.replace(/[^0-9.,]/g, '');
                        onProductsChange((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, unitPrice: value } : p))
                        );
                      }}
                      onBlur={() => {
                        if (!item.isGift && unitPrice !== null) {
                          onProductsChange((prev) =>
                            prev.map((p, i) => (i === idx
                              ? { ...p, unitPrice: formatDecimalMoneyInput(unitPrice) }
                              : p))
                          );
                        }
                      }}
                      className="text-right px-2"
                      required={idx === 0 && !item.isGift}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-9 text-muted-foreground hover:text-destructive"
                      onClick={() =>
                        onProductsChange((prev) => prev.filter((_, i) => i !== idx))
                      }
                      disabled={products.length === 1}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <div className="flex items-center justify-between gap-2 pl-1 pr-10">
                    <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                      <Checkbox
                        checked={Boolean(item.isGift)}
                        onCheckedChange={(checked) => {
                          const isGift = checked === true;
                          onProductsChange((prev) =>
                            prev.map((p, i) =>
                              i === idx
                                ? {
                                    ...p,
                                    isGift,
                                    unitPrice: isGift ? '0,00' : p.unitPrice === '0,00' ? '' : p.unitPrice,
                                  }
                                : p
                            )
                          );
                        }}
                      />
                      <Gift className="size-3.5 text-primary" />
                      <span>Brinde</span>
                    </label>
                    {item.isGift ? (
                      <span className="text-xs font-medium text-primary">
                        Sem valor monetário
                      </span>
                    ) : (
                      sub > 0 && (
                        <p className="text-xs text-muted-foreground text-right">
                          subtotal: {formatCurrency(sub)}
                        </p>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1 min-h-11 text-xs"
          disabled={products.length >= MAX_ORDER_ITEMS}
          title={products.length >= MAX_ORDER_ITEMS ? `Limite máximo de ${MAX_ORDER_ITEMS} itens atingido` : undefined}
          onClick={() =>
            onProductsChange((prev) => [...prev, { name: '', quantity: '1', unitPrice: '' }])
          }
        >
          <Plus className="size-3" /> Adicionar item
        </Button>
      </div>

      {totalPrice > 0 && (
        <div className="flex justify-end border-t pt-2">
          <span className="text-sm font-semibold">Total: {formatCurrency(totalPrice)}</span>
        </div>
      )}
    </div>
  );
}
