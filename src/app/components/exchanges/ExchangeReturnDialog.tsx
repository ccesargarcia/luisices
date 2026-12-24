import { useEffect, useMemo, useState } from 'react';
import { ExchangeItem, Order } from '../../types';
import { firebaseOrderService } from '../../../services/firebaseOrderService';
import {
  isExchangeManuallySettled,
  setExchangeSettledMarker,
  stripExchangeSettledMarker,
  getExchangeItemsValue,
  getExchangeOrderCompensationStatus,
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
import { Plus, Trash2, CheckCircle2, Loader2 } from 'lucide-react';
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
  const [items, setItems] = useState<EditableExchangeItem[]>([{ name: '', quantity: '1', value: '' }]);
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
          }))
        : [{ name: '', quantity: '1', value: '' }];
    setItems(loadedItems);
    setNotes(stripExchangeSettledMarker(selectedOrder.exchangeNotes));
    setSettled(isExchangeManuallySettled(selectedOrder));
  }, [open, selectedOrder?.id]);

  const estimatedTotal = useMemo(
    () =>
      items.reduce((sum, item) => {
        if (!item.name.trim()) return sum;
        const parsedQty = Number(item.quantity.trim());
        const qty = Number.isInteger(parsedQty) && parsedQty > 0 ? parsedQty : 0;
        const unit = item.value.trim() ? parseDecimalMoneyInput(item.value) ?? 0 : 0;
        return sum + Math.round(qty * unit * 100);
      }, 0) / 100,
    [items],
  );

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
      validItems.push({
        name,
        quantity: qty,
        ...(parsedValue !== null ? { value: parsedValue } : {}),
      });
    }

    if (validItems.length > MAX_ORDER_ITEMS) {
      toast.error(`Você pode registrar no máximo ${MAX_ORDER_ITEMS} itens recebidos por permuta.`);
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
  const estimatedCents = Math.round(estimatedTotal * 100);
  const deliveredCents = Math.round(deliveredValue * 100);
  const autoSettledByValue = estimatedCents >= deliveredCents && (estimatedCents > 0 || items.some((i) => i.name.trim()));
  const currentRecorded = getExchangeItemsValue(selectedOrder.exchangeItems);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Registrar retorno — {partnerName}</DialogTitle>
          <DialogDescription>
            Informe os itens, insumos ou serviços/divulgação recebidos em contrapartida.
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
            <div className="flex items-center gap-3 tabular-nums">
              <span>Valor: <strong>{formatCurrency(deliveredValue)}</strong></span>
              {currentRecorded > 0 && (
                <span className="text-muted-foreground">
                  Já registrado: {formatCurrency(currentRecorded)}
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <Label>Itens / Serviços recebidos</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={items.length >= MAX_ORDER_ITEMS}
                onClick={() => setItems((prev) => [...prev, { name: '', quantity: '1', value: '' }])}
                className="h-7 text-xs gap-1"
              >
                <Plus className="size-3.5" />
                Adicionar item
              </Button>
            </div>

            <div className="grid grid-cols-[1fr_68px_96px_32px] gap-2 px-1 text-[11px] font-medium text-muted-foreground">
              <span>Descrição (material ou serviço)</span>
              <span className="text-center">Qtd</span>
              <span className="text-right">Valor unit.</span>
              <span />
            </div>

            {items.map((item, idx) => (
              <div key={idx} className="grid grid-cols-[1fr_68px_96px_32px] gap-2 items-center">
                <Input
                  placeholder="Ex.: Papel Aspen 250g ou 3 Reels"
                  value={item.name}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                    )
                  }
                />
                <Input
                  type="number"
                  min="1"
                  className="text-center px-1"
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
            ))}

            <div className="flex justify-end text-xs text-muted-foreground">
              Valor estimado do retorno:{' '}
              <strong className="ml-1 text-foreground tabular-nums">
                {formatCurrency(estimatedTotal)}
              </strong>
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
                <span>Marcar permuta como compensada</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {autoSettledByValue
                  ? 'O valor estimado já cobre o entregue (compensação automática).'
                  : 'Use quando serviço/divulgação tiver sido cumprido sem equivalência exata em R$.'}
              </p>
            </div>
            <Switch checked={settled || autoSettledByValue} onCheckedChange={setSettled} disabled={autoSettledByValue} />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
            Salvar retorno
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
