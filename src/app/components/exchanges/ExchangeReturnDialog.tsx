import { useEffect, useMemo, useState } from 'react';
import { ExchangeItem, Order } from '../../types';
import { firebaseOrderService } from '../../../services/firebaseOrderService';
import {
  isExchangeManuallySettled,
  setExchangeSettledMarker,
  stripExchangeSettledMarker,
  getExchangeOrderCompensationDetail,
  getExchangeOrderCompensationStatus,
  getExchangeReceivedItemsValue,
} from '../../utils/exchanges';
import { parseDecimalMoneyInput } from '../../utils/parseDecimalMoneyInput';
import { formatCurrency } from '../../utils/currency';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Switch } from '../ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Plus, Trash2, CheckCircle2, Clock, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { MAX_ORDER_ITEMS } from '../../utils/orderLimits';

interface ExchangeReturnDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  partnerName: string;
  orders: Order[];
  initialOrderId?: string | null;
}

interface EditableExchangeItem {
  name: string;
  quantity: string;
  value: string;
  status: 'promised' | 'received';
  receivedAt?: string | null;
}

export function ExchangeReturnDialog({
  open,
  onOpenChange,
  partnerName,
  orders,
  initialOrderId,
}: ExchangeReturnDialogProps) {
  const defaultOrder = useMemo(() => {
    if (initialOrderId) {
      const found = orders.find((o) => o.id === initialOrderId);
      if (found) return found;
    }
    return (
      orders.find((o) => o.status !== 'cancelled' && getExchangeOrderCompensationStatus(o) !== 'settled') ||
      orders[0] ||
      null
    );
  }, [orders, initialOrderId]);

  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [items, setItems] = useState<EditableExchangeItem[]>([
    { name: '', quantity: '1', value: '', status: 'received' },
  ]);
  const [notes, setNotes] = useState('');
  const [settled, setSettled] = useState(false);
  const [saving, setSaving] = useState(false);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) || defaultOrder,
    [orders, selectedOrderId, defaultOrder],
  );

  useEffect(() => {
    if (!open) return;
    if (defaultOrder) {
      setSelectedOrderId(defaultOrder.id);
    }
  }, [open, defaultOrder]);

  useEffect(() => {
    if (!open || !selectedOrder) return;
    const loadedItems: EditableExchangeItem[] =
      selectedOrder.exchangeItems && selectedOrder.exchangeItems.length > 0
        ? selectedOrder.exchangeItems.map((item) => ({
            name: item.name,
            quantity: String(item.quantity || 1),
            value: item.value != null ? Number(item.value).toFixed(2).replace('.', ',') : '',
            status: item.status === 'received' ? 'received' : 'promised',
            receivedAt: item.receivedAt || null,
          }))
        : [{ name: '', quantity: '1', value: '', status: 'received' }];
    setItems(loadedItems);
    setNotes(stripExchangeSettledMarker(selectedOrder.exchangeNotes));
    setSettled(isExchangeManuallySettled(selectedOrder));
  }, [open, selectedOrder?.id]);

  const totals = useMemo(() => {
    let promisedCents = 0;
    let receivedCents = 0;
    for (const item of items) {
      if (!item.name.trim()) continue;
      const parsedQty = Number(item.quantity.trim());
      const qty = Number.isInteger(parsedQty) && parsedQty > 0 ? parsedQty : 0;
      const unit = item.value.trim() ? parseDecimalMoneyInput(item.value) ?? 0 : 0;
      const cents = Math.round(qty * unit * 100);
      if (item.status === 'received') {
        receivedCents += cents;
      } else {
        promisedCents += cents;
      }
    }
    return {
      promisedTotal: promisedCents / 100,
      receivedTotal: receivedCents / 100,
      receivedCents,
    };
  }, [items]);

  const handleSave = async () => {
    if (!selectedOrder || saving) return;

    const validItems: ExchangeItem[] = [];
    for (const item of items) {
      const name = item.name.trim();
      if (!name) continue;
      const trimmedQty = item.quantity.trim();
      const qty = trimmedQty ? Number(trimmedQty) : Number.NaN;
      if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
        toast.error(`Informe uma quantidade inteira válida para "${name}".`);
        return;
      }
      const parsedValue = item.value.trim() ? parseDecimalMoneyInput(item.value) : null;
      if (item.value.trim() && parsedValue === null) {
        toast.error(`Informe um valor válido para "${name}".`);
        return;
      }
      const isReceived = item.status === 'received';
      validItems.push({
        name,
        quantity: qty,
        ...(parsedValue !== null ? { value: parsedValue } : {}),
        status: item.status,
        ...(isReceived ? { receivedAt: item.receivedAt || new Date().toISOString() } : {}),
      });
    }

    if (validItems.length > MAX_ORDER_ITEMS) {
      toast.error(`Você pode registrar no máximo ${MAX_ORDER_ITEMS} itens na permuta.`);
      return;
    }

    const nextNotes = setExchangeSettledMarker(notes, settled);

    setSaving(true);
    try {
      await firebaseOrderService.updateOrder(
        selectedOrder.id,
        {
          exchangeItems: validItems.length > 0 ? validItems : null,
          exchangeNotes: nextNotes || null,
        },
        selectedOrder.version,
      );
      toast.success('Retorno da permuta atualizado com sucesso.');
      onOpenChange(false);
    } catch (err: any) {
      console.error('Erro ao registrar retorno de permuta:', err);
      toast.error(err?.message || 'Não foi possível salvar o retorno da permuta.');
    } finally {
      setSaving(false);
    }
  };

  if (!selectedOrder) return null;

  const deliveredValue = Math.max(0, Number(selectedOrder.price) || 0);
  const deliveredCents = Math.round(deliveredValue * 100);
  const previewBalance = (totals.receivedCents - deliveredCents) / 100;
  const hasNamedReceivedItem = items.some((i) => i.name.trim() && i.status === 'received');
  const autoSettledByValue = totals.receivedCents >= deliveredCents && (totals.receivedCents > 0 || hasNamedReceivedItem);
  const currentDetail = getExchangeOrderCompensationDetail(selectedOrder);
  const currentConfirmedReceived = getExchangeReceivedItemsValue(selectedOrder.exchangeItems);

  const toggleItemStatus = (idx: number) => {
    setItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const nextStatus: 'promised' | 'received' = row.status === 'received' ? 'promised' : 'received';
        return {
          ...row,
          status: nextStatus,
          receivedAt: nextStatus === 'received' ? (row.receivedAt || new Date().toISOString()) : null,
        };
      }),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Registrar retorno — {partnerName}</DialogTitle>
          <DialogDescription>
            Separe o que foi combinado do que foi efetivamente recebido. O status de produção do pedido não é alterado automaticamente.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {orders.length > 1 && (
            <div className="space-y-1.5">
              <Label>Permuta vinculada</Label>
              <Select value={selectedOrder.id} onValueChange={setSelectedOrderId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {orders.map((order) => (
                    <SelectItem key={order.id} value={order.id}>
                      {order.orderNumber ? `${order.orderNumber} · ` : ''}
                      {order.productName} ({formatCurrency(order.price || 0)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-muted-foreground">Entregamos: </span>
              <strong className="text-foreground">{selectedOrder.productName}</strong>
            </div>
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span>Entregue: <strong>{formatCurrency(deliveredValue)}</strong></span>
              <span className="text-muted-foreground">
                Recebido atual: <strong className="text-foreground">{formatCurrency(currentConfirmedReceived)}</strong>
              </span>
            </div>
          </div>

          {currentDetail.hasUnconfirmedLegacyItems && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
              Esta permuta possui itens antigos sem confirmação de recebimento. Eles foram carregados como <strong>Combinado</strong>; clique em &quot;Confirmar&quot; apenas nos que já foram efetivamente recebidos.
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Label>Itens / Serviços da contrapartida</Label>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={items.length >= MAX_ORDER_ITEMS}
                  onClick={() =>
                    setItems((prev) => [...prev, { name: '', quantity: '1', value: '', status: 'promised' }])
                  }
                  className="h-7 text-xs gap-1"
                >
                  <Plus className="size-3.5" />
                  Combinado
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={items.length >= MAX_ORDER_ITEMS}
                  onClick={() =>
                    setItems((prev) => [...prev, { name: '', quantity: '1', value: '', status: 'received', receivedAt: new Date().toISOString() }])
                  }
                  className="h-7 text-xs gap-1 border-primary/30 text-primary"
                >
                  <Plus className="size-3.5" />
                  Recebido
                </Button>
              </div>
            </div>

            <div className="hidden sm:grid sm:grid-cols-[1fr_60px_90px_104px_32px] gap-2 px-1 text-[11px] font-medium text-muted-foreground">
              <span>Descrição</span>
              <span className="text-center">Qtd</span>
              <span className="text-right">Valor unit.</span>
              <span className="text-center">Situação</span>
              <span />
            </div>

            {items.map((item, idx) => {
              const isReceived = item.status === 'received';
              return (
                <div
                  key={idx}
                  className="grid grid-cols-1 gap-2 rounded-lg border bg-muted/20 p-2.5 sm:border-0 sm:bg-transparent sm:p-0 sm:grid-cols-[1fr_60px_90px_104px_32px] sm:items-center"
                >
                  <Input
                    placeholder="Ex.: Papel Aspen 250g ou 3 Reels"
                    value={item.name}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                      )
                    }
                  />
                  <div className="grid grid-cols-[64px_1fr_auto_32px] gap-2 items-center sm:contents">
                    <Input
                      type="number"
                      min="1"
                      className="text-center px-1"
                      aria-label={`Quantidade do item ${idx + 1}`}
                      value={item.quantity}
                      onChange={(e) =>
                        setItems((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)),
                        )
                      }
                    />
                    <Input
                      type="text"
                      inputMode="decimal"
                      placeholder="0,00"
                      aria-label={`Valor unitário do item ${idx + 1}`}
                      className="text-right px-2"
                      value={item.value}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.,]/g, '');
                        setItems((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, value: val } : row)),
                        );
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant={isReceived ? 'default' : 'outline'}
                      onClick={() => toggleItemStatus(idx)}
                      className="h-9 px-2 text-xs gap-1"
                      title={isReceived ? 'Clique para voltar para Combinado' : 'Clique para confirmar recebimento'}
                    >
                      {isReceived ? (
                        <>
                          <CheckCircle2 className="size-3.5" />
                          Recebido
                        </>
                      ) : (
                        <>
                          <Clock className="size-3.5" />
                          Confirmar
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={items.length === 1}
                      onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Remover item ${idx + 1}`}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              );
            })}

            <div className="rounded-lg border bg-muted/20 px-3 py-2 text-xs grid grid-cols-1 sm:grid-cols-3 gap-2 tabular-nums">
              <div>
                <span className="text-muted-foreground">Combinado (pendente): </span>
                <strong className="text-foreground">{formatCurrency(totals.promisedTotal)}</strong>
              </div>
              <div>
                <span className="text-muted-foreground">Efetivamente recebido: </span>
                <strong className="text-foreground">{formatCurrency(totals.receivedTotal)}</strong>
              </div>
              <div className="sm:text-right">
                <span className="text-muted-foreground">Saldo após salvar: </span>
                <strong className={previewBalance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}>
                  {previewBalance >= 0 ? '+' : ''}{formatCurrency(previewBalance)}
                </strong>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="exchange-return-notes">Observações da contrapartida</Label>
            <Textarea
              id="exchange-return-notes"
              rows={2}
              placeholder="Link da divulgação, data prevista ou detalhes do material..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-2.5">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <CheckCircle2 className="size-4 text-primary" />
                <span>Quitar permuta manualmente</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {autoSettledByValue
                  ? 'O valor recebido já cobre o entregue (compensação por valor).'
                  : 'Use quando serviço/divulgação tiver sido cumprido sem equivalência exata em R$. Será exibida como Compensada (manual).'}
              </p>
            </div>
            <Switch checked={settled} onCheckedChange={setSettled} aria-label="Quitar permuta manualmente" />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving} className="gap-2">
            {saving && <Loader2 className="size-4 animate-spin" />}
            Salvar retorno
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
