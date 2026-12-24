import React, { useState, useEffect } from 'react';
import { Quote, QuoteItem, QuoteStatus, Customer, Tag, Product } from '../../types';
import { formatCurrency } from '../../utils/currency';
import { TagInput } from '../TagInput';
import { TAG_COLORS } from '../../utils/tagColors';
import { useAuth } from '../../../contexts/AuthContext';
import { useOrders } from '../../../contexts/OrdersContext';
import { firebaseCustomerService } from '../../../services/firebaseCustomerService';
import { firebaseProductService } from '../../../services/firebaseProductService';
import { firebaseQuoteService } from '../../../services/firebaseQuoteService';
import { trackQuoteCreated } from '../../../services/analyticsService';
import { NewOrderCustomerSelect } from '../orders/NewOrderCustomerSelect';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Alert, AlertDescription } from '../ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import {
  Plus,
  Trash2,
  Loader2,
  UserPlus,
  AlertTriangle,
  Truck,
  BookOpen,
} from 'lucide-react';
import { EMPTY_ITEM, defaultDelivery, calculateQuoteTotals, validateQuoteMath } from './quoteHelpers';
import { MAX_ORDER_ITEMS } from '../../utils/orderLimits';
import { toast } from 'sonner';
import { useUserSettings } from '../../../hooks/useUserSettings';
import { SuperfreteCalculatorDialog } from '../shipping/SuperfreteCalculatorDialog';
import { isSuperfreteDevEnvironment } from '../../../lib/firebase';

interface FormState {
  customerName: string;
  customerPhone: string;
  customerId?: string;
  items: QuoteItem[];
  discount: string;
  discountType: 'percent' | 'fixed';
  paymentCondition: string;
  deliveryType: 'pickup' | 'delivery' | '';
  deliveryAddress: string;
  deliveryDate: string;
  validUntil: string;
  notes: string;
  tags: Tag[];
  cardColor: string;
  status: QuoteStatus;
}

function emptyForm(): FormState {
  return {
    customerName: '',
    customerPhone: '',
    customerId: undefined,
    items: [{ ...EMPTY_ITEM }],
    discount: '',
    discountType: 'percent',
    paymentCondition: '',
    deliveryType: '',
    deliveryAddress: '',
    deliveryDate: defaultDelivery(),
    validUntil: '',
    notes: '',
    tags: [],
    cardColor: '',
    status: 'draft',
  };
}

function formFromQuote(q: Quote): FormState {
  return {
    customerName: q.customerName,
    customerPhone: q.customerPhone,
    customerId: q.customerId,
    items: q.items.length ? q.items : [{ ...EMPTY_ITEM }],
    discount: q.discount != null ? String(q.discount) : '',
    discountType: q.discountType ?? 'percent',
    paymentCondition: q.paymentCondition || '',
    deliveryType: q.deliveryType || '',
    deliveryAddress: q.deliveryAddress || '',
    deliveryDate: q.deliveryDate,
    validUntil: q.validUntil || '',
    notes: q.notes || '',
    tags: q.tags || [],
    cardColor: q.cardColor || '',
    status: q.status,
  };
}

interface QuoteFormDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing?: Quote | null;
  onSaved: () => void;
}

export function QuoteFormDialog({
  open,
  onOpenChange,
  editing,
  onSaved,
}: QuoteFormDialogProps) {
  const { user, isAdmin, hasPermission } = useAuth();
  const canUseSuperfrete = isAdmin || hasPermission((p) => Boolean(p?.superfrete));
  const { activePartnerId } = useOrders();
  const { settings } = useUserSettings();
  const [form, setForm] = useState<FormState>(editing ? formFromQuote(editing) : emptyForm());
  const [saving, setSaving] = useState(false);
  const [superfreteCalcOpen, setSuperfreteCalcOpen] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<string>('');
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogOpenIdx, setCatalogOpenIdx] = useState<number | null>(null);

  // Reset form whenever dialog opens
  useEffect(() => {
    if (open) {
      setForm(editing ? formFromQuote(editing) : emptyForm());
      setSelectedCustomer(editing?.customerId ?? '');
    }
  }, [open, editing]);

  // Load registered customers when dialog opens
  useEffect(() => {
    if (open && user) {
      const targetUid = editing ? editing.userId : (activePartnerId || user.uid);
      firebaseCustomerService.getCustomers(targetUid).then(setCustomers);
      firebaseProductService.getProducts(targetUid).then(setCatalogProducts);
    }
  }, [open, user, editing, activePartnerId]);

  // Fill form fields when a customer is selected from the list
  useEffect(() => {
    if (selectedCustomer && selectedCustomer !== 'new') {
      const c = customers.find((c) => c.id === selectedCustomer);
      if (c) {
        setForm((f) => ({
          ...f,
          customerName: c.name,
          customerPhone: c.phone,
          customerId: c.id,
        }));
      }
    } else if (selectedCustomer === 'new') {
      setForm((f) => ({ ...f, customerName: '', customerPhone: '', customerId: undefined }));
    }
  }, [selectedCustomer, customers]);

  function handleOpen(v: boolean) {
    onOpenChange(v);
  }

  function setItem(idx: number, field: keyof QuoteItem, value: string | number) {
    setForm((f) => {
      const items = [...f.items];
      items[idx] = { ...items[idx], [field]: field === 'name' ? value : Number(value) };
      return { ...f, items };
    });
  }

  function addItem() {
    setForm((f) => {
      if (f.items.length >= MAX_ORDER_ITEMS) {
        toast.error(`Um orçamento pode ter no máximo ${MAX_ORDER_ITEMS} itens.`);
        return f;
      }
      return { ...f, items: [...f.items, { ...EMPTY_ITEM }] };
    });
  }

  function removeItem(idx: number) {
    setForm((f) => ({ ...f, items: f.items.filter((_, i) => i !== idx) }));
  }

  const totals = calculateQuoteTotals(form.items, form.discount ? Number(form.discount) : 0, form.discountType);
  const { subtotal, discountAmount: discountAmt, total: finalTotal } = totals;

  async function handleSave() {
    const discountValue = form.discount === '' ? 0 : Number(form.discount);
    if (!Number.isFinite(discountValue) || discountValue < 0) {
      toast.error('O desconto deve ser igual ou superior a 0.');
      return;
    }
    if (form.discountType === 'percent' && discountValue > 100) {
      toast.error('O desconto percentual não pode ser superior a 100%.');
      return;
    }
    try {
      validateQuoteMath(form.items, discountValue, form.discountType);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Revise os valores do orçamento.');
      return;
    }
    const trimmedName = form.customerName.trim();
    const trimmedPhone = form.customerPhone.trim();
    if (!trimmedName) {
      toast.error('Informe o nome do cliente');
      return;
    }
    if (!trimmedPhone) {
      toast.error('Informe o telefone do cliente');
      return;
    }
    if (form.items.some((i) => !i.name.trim())) {
      toast.error('Preencha o nome de todos os itens');
      return;
    }
    if (!form.deliveryDate) {
      toast.error('Informe a data de entrega');
      return;
    }

    setSaving(true);
    try {
      let finalCustomerId = form.customerId;
      const targetUserId = editing ? editing.userId : (activePartnerId || user?.uid);

      // Se for novo cliente ou cliente sem ID salvo, auto-cadastrar/localizar na base
      if (targetUserId && (!finalCustomerId || selectedCustomer === 'new')) {
        try {
          const existingCustomer = await firebaseCustomerService.findCustomerByPhoneOrDigits(
            targetUserId,
            trimmedPhone
          );

          if (existingCustomer) {
            finalCustomerId = existingCustomer.id;
          } else {
            finalCustomerId = await firebaseCustomerService.createCustomer(targetUserId, {
              name: trimmedName,
              phone: trimmedPhone,
              status: 'active',
            });
          }
        } catch (custErr: any) {
          if (custErr?.message?.includes('DUPLICATE_PHONE')) {
            const fallback = await firebaseCustomerService.findCustomerByPhoneOrDigits(
              targetUserId,
              trimmedPhone
            );
            if (fallback) finalCustomerId = fallback.id;
          } else {
            console.warn('[QuoteFormDialog] Erro não-bloqueante ao salvar cliente:', custErr);
          }
        }
      }

      const payload: Partial<Quote> = {
        userId: targetUserId,
        customerName: trimmedName,
        customerPhone: trimmedPhone,
        customerId: finalCustomerId || undefined,
        items: form.items,
        totalPrice: finalTotal,
        discount: form.discount ? parseFloat(form.discount) : undefined,
        discountType: form.discount ? form.discountType : undefined,
        paymentCondition: form.paymentCondition.trim() || undefined,
        deliveryType: form.deliveryType || undefined,
        deliveryAddress:
          form.deliveryType === 'delivery'
            ? form.deliveryAddress.trim() || undefined
            : undefined,
        status: form.status,
        deliveryDate: form.deliveryDate,
        validUntil: form.validUntil || undefined,
        notes: form.notes || undefined,
        tags: form.tags.length ? form.tags : undefined,
        cardColor: form.cardColor || undefined,
      };

      if (editing) {
        await firebaseQuoteService.updateQuote(editing.id, payload);
        toast.success('Orçamento atualizado!');
      } else {
        const createdQuote = await firebaseQuoteService.createQuote(payload);
        trackQuoteCreated(
          createdQuote.id,
          form.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
        );
        toast.success('Orçamento criado!');
      }
      onSaved();
      handleOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar orçamento');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpen}>
      <DialogContent size="2xl" noPadding className="max-h-[90dvh] flex flex-col overflow-hidden">
        <DialogHeader className="p-4 sm:p-6 pb-3 border-b border-border">
          <DialogTitle>{editing ? 'Editar Orçamento' : 'Novo Orçamento'}</DialogTitle>
          <DialogDescription className="sr-only">Formulário de criação ou edição de orçamento</DialogDescription>
        </DialogHeader>

        <DialogBody className="p-4 sm:p-6 space-y-5">
          {/* Seletor com busca e cadastro automático de Cliente */}
          <NewOrderCustomerSelect
            selectedCustomer={selectedCustomer}
            onSelectCustomer={(val) => {
              setSelectedCustomer(val);
              if (val === 'new') {
                setForm((f) => ({ ...f, customerId: undefined }));
              }
            }}
            customers={customers}
            isNewCustomer={selectedCustomer === 'new' || (!selectedCustomer && !!form.customerName)}
            customerName={form.customerName}
            onCustomerNameChange={(name) => setForm((f) => ({ ...f, customerName: name }))}
            customerPhone={form.customerPhone}
            onCustomerPhoneChange={(phone) => setForm((f) => ({ ...f, customerPhone: phone }))}
            customerEmail=""
            onCustomerEmailChange={() => {}}
            triggerId="q-customer"
            nameInputId="q-cname"
            phoneInputId="q-cphone"
            hideEmailField={true}
          />

          {/* Itens */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label>Itens / Produtos *</Label>
              <span
                className={
                  form.items.length >= MAX_ORDER_ITEMS
                    ? 'text-xs font-medium text-amber-600 dark:text-amber-400'
                    : 'text-xs text-muted-foreground'
                }
              >
                {form.items.length}/{MAX_ORDER_ITEMS} itens (máx. {MAX_ORDER_ITEMS})
              </span>
            </div>

            <div className="min-w-0 overflow-hidden rounded-md border">
              <div className="min-w-0">
                {/* Header */}
                <div className="hidden grid-cols-[30px_1fr_52px_76px_76px_30px] gap-1.5 bg-muted px-2 py-2 text-xs font-medium text-muted-foreground sm:grid">
                  <span />
                  <span>Produto / Serviço</span>
                  <span className="text-center">Qtd</span>
                  <span className="text-right">Unit.</span>
                  <span className="text-right">Subtotal</span>
                  <span />
                </div>
                {form.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="grid min-w-0 grid-cols-[32px_minmax(0,1fr)_48px_68px_68px_32px] items-center gap-1 border-t px-2 py-2 sm:grid-cols-[30px_1fr_52px_76px_76px_30px] sm:gap-1.5"
                  >
                    {/* Catalog picker button */}
                    <Popover
                      open={catalogOpenIdx === idx}
                      onOpenChange={(v) => {
                        setCatalogOpenIdx(v ? idx : null);
                        if (v) setCatalogSearch('');
                      }}
                    >
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="col-start-1 row-start-1 size-8 shrink-0 sm:col-auto sm:row-auto"
                          title="Selecionar produto"
                        >
                          <BookOpen className="size-3.5" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-64 p-2" align="start">
                        <Input
                          placeholder="Buscar produto..."
                          value={catalogSearch}
                          onChange={(e) => setCatalogSearch(e.target.value)}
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
                                  setItem(idx, 'name', p.name);
                                  setItem(idx, 'unitPrice', p.unitPrice);
                                  setCatalogOpenIdx(null);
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
                      placeholder="Ex: Camiseta personalizada"
                      value={item.name}
                      onChange={(e) => setItem(idx, 'name', e.target.value)}
                      className="col-span-4 col-start-2 row-start-1 h-8 min-w-0 w-full text-sm sm:col-auto sm:row-auto"
                    />
                    <Input
                      type="number"
                      min={1}
                      value={item.quantity}
                      onChange={(e) => setItem(idx, 'quantity', e.target.value)}
                      className="col-start-3 row-start-2 h-8 w-full shrink-0 text-center sm:col-auto sm:row-auto sm:w-auto"
                    />
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="0,00"
                      value={item.unitPrice || ''}
                      onChange={(e) => setItem(idx, 'unitPrice', e.target.value)}
                      className="col-start-4 row-start-2 h-8 w-full shrink-0 text-right sm:col-auto sm:row-auto sm:w-auto"
                    />
                    <div className="col-start-5 row-start-2 min-w-0 text-right text-sm font-medium sm:col-auto sm:row-auto sm:pr-1">
                      {formatCurrency(item.quantity * item.unitPrice)}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="col-start-6 row-start-1 size-8 shrink-0 text-destructive hover:text-destructive sm:col-auto sm:row-auto"
                      disabled={form.items.length === 1}
                      onClick={() => removeItem(idx)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}

                {/* Subtotal / Desconto / Total */}
                {discountAmt > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_48px_68px_68px_28px] items-center gap-1 border-t bg-muted px-2 py-2 sm:grid-cols-[1fr_52px_76px_76px_30px] sm:gap-1.5">
                    <span className="col-span-3 text-sm text-right text-muted-foreground">
                      Subtotal
                    </span>
                    <span className="text-sm text-right text-muted-foreground">
                      {formatCurrency(subtotal)}
                    </span>
                    <span />
                  </div>
                )}
                {discountAmt > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_48px_68px_68px_28px] items-center gap-1 border-t bg-muted px-2 py-2 sm:grid-cols-[1fr_52px_76px_76px_30px] sm:gap-1.5">
                    <span className="col-span-3 text-sm text-right text-green-700 dark:text-green-400">
                      Desconto (
                      {form.discountType === 'percent'
                        ? `${form.discount}%`
                        : formatCurrency(parseFloat(form.discount))}
                      )
                    </span>
                    <span className="text-sm text-right text-green-700 dark:text-green-400">
                      -{formatCurrency(discountAmt)}
                    </span>
                    <span />
                  </div>
                )}
                <div className="grid grid-cols-[minmax(0,1fr)_48px_68px_68px_28px] items-center gap-1 border-t bg-muted px-2 py-2 sm:grid-cols-[1fr_52px_76px_76px_30px] sm:gap-1.5">
                  <span className="col-span-3 text-sm font-semibold text-right">Total</span>
                  <span className="text-sm font-bold text-right">
                    {formatCurrency(finalTotal)}
                  </span>
                  <span />
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={addItem} className="min-h-11">
                <Plus className="size-3 mr-1" /> Adicionar item
              </Button>
            </div>
          </div>

          {/* Datas + custo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="q-delivery">Data de entrega *</Label>
              <Input
                id="q-delivery"
                type="date"
                value={form.deliveryDate}
                onChange={(e) => setForm({ ...form, deliveryDate: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="q-valid">Válido até (opcional)</Label>
              <Input
                id="q-valid"
                type="date"
                value={form.validUntil}
                onChange={(e) => setForm({ ...form, validUntil: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select
                value={form.status}
                onValueChange={(v) => setForm({ ...form, status: v as QuoteStatus })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Rascunho</SelectItem>
                  <SelectItem value="sent">Enviado</SelectItem>
                  <SelectItem value="rejected">Rejeitado</SelectItem>
                  <SelectItem value="expired">Expirado</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Desconto + Pagamento */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Desconto (opcional)</Label>
              <div className="flex gap-2">
                <Input
                  type="number"
                  min={0}
                  max={form.discountType === 'percent' ? 100 : subtotal}
                  step="0.01"
                  placeholder="0"
                  value={form.discount}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === '') {
                      setForm({ ...form, discount: '' });
                      return;
                    }
                    const numericValue = Math.max(0, Number(value));
                    const normalizedValue = form.discountType === 'percent'
                      ? Math.min(100, numericValue)
                      : numericValue;
                    setForm({ ...form, discount: String(normalizedValue) });
                  }}
                />
                <Select
                  value={form.discountType}
                  onValueChange={(v) =>
                    setForm({ ...form, discountType: v as 'percent' | 'fixed' })
                  }
                >
                  <SelectTrigger className="w-20">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">%</SelectItem>
                    <SelectItem value="fixed">R$</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="q-payment">Condição de pagamento</Label>
              <Input
                id="q-payment"
                list="payment-options"
                placeholder="Ex: 50% entrada + 50% na entrega"
                value={form.paymentCondition}
                onChange={(e) => setForm({ ...form, paymentCondition: e.target.value })}
              />
              <datalist id="payment-options">
                <option value="À vista" />
                <option value="PIX" />
                <option value="50% entrada + 50% na entrega" />
                <option value="30% entrada + 70% na entrega" />
                <option value="Parcelado 2x" />
                <option value="Parcelado 3x" />
                <option value="Parcelado 6x" />
                <option value="Parcelado 12x" />
                <option value="Boleto 30 dias" />
                <option value="Cartão de crédito" />
              </datalist>
            </div>
          </div>

          {/* Forma de entrega */}
          <div className="space-y-2">
            <Label>Forma de entrega</Label>
            <div className="flex gap-3">
              <Button
                type="button"
                variant={form.deliveryType === 'pickup' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setForm({ ...form, deliveryType: 'pickup', deliveryAddress: '' })}
              >
                Retirada na loja
              </Button>
              <Button
                type="button"
                variant={form.deliveryType === 'delivery' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setForm({ ...form, deliveryType: 'delivery' })}
              >
                <Truck className="size-4 mr-1.5" /> Entrega
              </Button>
            </div>
            {form.deliveryType === 'delivery' && (
              <div className="space-y-2">
                <Input
                  placeholder="Endereço de entrega (ou CEP)"
                  value={form.deliveryAddress}
                  onChange={(e) => setForm({ ...form, deliveryAddress: e.target.value })}
                />
                {isSuperfreteDevEnvironment && settings?.superfreteEnabled && canUseSuperfrete && (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSuperfreteCalcOpen(true)}
                      className="gap-1.5 text-xs text-primary border-primary/30 hover:bg-primary/5"
                    >
                      <Truck className="size-3.5" />
                      Calcular Frete (SuperFrete)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Observações */}
          <div className="space-y-2">
            <Label htmlFor="q-notes">Observações</Label>
            <Textarea
              id="q-notes"
              placeholder="Detalhes adicionais do orçamento..."
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={3}
            />
          </div>

          {/* Tags */}
          <div className="space-y-2">
            <Label>Tags</Label>
            <TagInput
              tags={form.tags}
              onChange={(tags) => setForm({ ...form, tags })}
              placeholder="Adicionar tag..."
            />
          </div>

          {/* Cor do card */}
          <div className="space-y-2">
            <Label>Cor do card</Label>
              <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setForm({ ...form, cardColor: '' })}
                className={`size-7 rounded-full border-2 flex items-center justify-center text-xs transition-all ${
                  !form.cardColor
                    ? 'border-foreground scale-110'
                    : 'border-muted-foreground/40 hover:border-muted-foreground'
                }`}
              >
                ✕
              </button>
              {TAG_COLORS.map(({ value: color, name }) => (
                <button
                  key={color}
                  type="button"
                  onClick={() =>
                    setForm({
                      ...form,
                      cardColor: form.cardColor === color ? '' : color,
                    })
                  }
                  className={`size-7 rounded-full border-2 transition-all ${
                    form.cardColor === color
                      ? 'border-foreground scale-110'
                      : 'border-transparent hover:scale-105'
                  }`}
                  style={{ backgroundColor: color }}
                  title={name}
                />
              ))}
            </div>
          </div>
        </DialogBody>

        <DialogFooter className="p-4 sm:p-6 pt-3 border-t border-border flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => handleOpen(false)}>
            Cancelar
          </Button>
          <Button onClick={handleSave} disabled={saving} className="w-full sm:w-auto">
            {saving ? (
              <>
                <Loader2 className="size-4 mr-2 animate-spin" /> Salvando...
              </>
            ) : (
              'Salvar Orçamento'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>

      {isSuperfreteDevEnvironment && settings?.superfreteEnabled && canUseSuperfrete && (
        <SuperfreteCalculatorDialog
          isOpen={superfreteCalcOpen}
          onClose={() => setSuperfreteCalcOpen(false)}
          destinationZipCode={
            customers.find((c) => c.id === form.customerId)?.zipCode || form.deliveryAddress
          }
          customerName={form.customerName}
          onSelectService={(svc) => {
            const freightName = `Frete (${svc.name})`;
            const existingIdx = form.items.findIndex((it) =>
              it.name.toLowerCase().startsWith('frete (')
            );
            if (existingIdx >= 0) {
              const updated = [...form.items];
              updated[existingIdx] = { name: freightName, quantity: 1, unitPrice: svc.price };
              setForm((f) => ({ ...f, items: updated }));
            } else {
              setForm((f) => ({
                ...f,
                items: [
                  ...f.items.filter((it) => it.name.trim() !== ''),
                  { name: freightName, quantity: 1, unitPrice: svc.price },
                ],
              }));
            }
            toast.success(`${svc.name} (${formatCurrency(svc.price)}) adicionado ao orçamento!`);
          }}
        />
      )}
    </Dialog>
  );
}
