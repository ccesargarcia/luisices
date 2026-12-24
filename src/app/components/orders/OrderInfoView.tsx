import { Order, Customer } from '../../types';
import { Badge } from '../ui/badge';
import {
  Calendar,
  DollarSign,
  Package,
  Phone,
  User,
  FileText,
  Clock,
  Tag as TagIcon,
  Repeat2,
  UserRoundCheck,
  Mic,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';

import { formatDate } from '../../utils/date';
import { formatCurrency } from '../../utils/currency';
import { getTextColor } from '../../utils/tagColors';
import { normalizeOrderItems } from '../../utils/normalizeOrderItems';
import { reconstructOrderProducts } from '../../utils/reconstructOrderProducts';
import { useOrders } from '../../../contexts/OrdersContext';
import { OrderShippingSection } from './OrderShippingSection';
import {
  getCompensationStatusLabel,
  getExchangeOrderCompensationDetail,
  getExchangePromisedItems,
  getExchangeReceivedItems,
  stripExchangeSettledMarker,
} from '../../utils/exchanges';

export type OrderInfoViewPart = 'summary' | 'payments' | 'shipping' | 'all';

interface OrderInfoViewProps {
  order: Order;
  customer?: Customer | null;
  onOrderUpdated?: (order: Order) => void;
  /**
   * Fatia exibida (recomposição do modal de detalhes em abas):
   * - `summary`: cliente/produtos/valores/prazo/criação/permuta/observações/tags/Alexa;
   * - `payments`: informações de pagamento + custo real/margem;
   * - `shipping`: seção SuperFrete;
   * - `all` (padrão): tudo, como antes da recomposição.
   */
  part?: OrderInfoViewPart;
}

export function OrderInfoView({ order, customer, onOrderUpdated, part = 'all' }: OrderInfoViewProps) {
  const showSummary = part === 'all' || part === 'summary';
  const showPayments = part === 'all' || part === 'payments';
  const showShipping = part === 'all' || part === 'shipping';
  const { teamMembers } = useOrders();
  const createdByDisplay = (order.createdByName && order.createdByName !== 'Usuário proprietário')
    ? order.createdByName
    : teamMembers.find(m => m.uid === order.userId)?.displayName
      || (order.createdByName && order.createdByName !== 'Usuário proprietário' ? order.createdByName : undefined)
      || 'Usuário proprietário';

  return (
    <>
      {showSummary && (
      <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <User className="size-5 text-muted-foreground mt-0.5" />
            <div>
              <div className="text-sm text-muted-foreground">Cliente</div>
              <div className="font-medium">{order.customerName}</div>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Phone className="size-5 text-muted-foreground mt-0.5" />
            <div>
              <div className="text-sm text-muted-foreground">Telefone</div>
              <div className="font-medium">{order.customerPhone}</div>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Package className="size-5 text-muted-foreground mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="text-sm text-muted-foreground">Produto(s)</div>
              {order.items && order.items.length > 0 ? (
                <div className="space-y-1.5 mt-1">
                  {normalizeOrderItems(order.items).map((item, idx) => {
                    const unitPrice = item.isGift
                      ? 0
                      : typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0
                        ? item.unitPrice
                        : (Number(item.quantity) > 0 && typeof item.price === 'number' && item.price > 0
                            ? item.price / Number(item.quantity)
                            : (typeof item.unitPrice === 'number' ? item.unitPrice : 0));
                    return (
                      <div key={idx} className="flex justify-between items-baseline text-sm gap-2">
                        <span className="font-medium truncate">
                          {item.name} {item.quantity > 1 ? `(${item.quantity}x)` : ''}
                        </span>
                        {item.isGift ? (
                          <span className="text-xs font-medium text-primary bg-primary/10 px-2 py-0.5 rounded-full whitespace-nowrap">
                            Brinde
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground whitespace-nowrap">
                            {formatCurrency(unitPrice)} / un
                          </span>
                        )}
                      </div>
                    );
                  })}
                  <div className="text-xs text-muted-foreground pt-1 border-t border-border/40">
                    Total: {order.quantity} {order.quantity === 1 ? 'unidade' : 'unidades'}
                  </div>
                </div>
              ) : (() => {
                const reconstructed = reconstructOrderProducts(order.productName || '', order.quantity, order.price, order.unitPrice);
                if (reconstructed.length > 1) {
                  const totalQty = reconstructed.reduce((s, r) => s + (parseInt(r.quantity, 10) || 1), 0);
                  return (
                    <div className="space-y-1.5 mt-1">
                      {reconstructed.map((item, idx) => (
                        <div key={idx} className="flex justify-between items-baseline text-sm gap-2">
                          <span className="font-medium truncate">
                            {item.name} {parseInt(item.quantity, 10) > 1 ? `(${item.quantity}x)` : ''}
                          </span>
                          {item.unitPrice ? (
                            <span className="text-xs text-muted-foreground whitespace-nowrap">
                              R$ {item.unitPrice} / un
                            </span>
                          ) : null}
                        </div>
                      ))}
                      <div className="text-xs text-muted-foreground pt-1 border-t border-border/40">
                        Total: {totalQty} {totalQty === 1 ? 'unidade' : 'unidades'}
                      </div>
                    </div>
                  );
                }
                return (
                  <>
                    <div className="font-medium">{order.productName}</div>
                    <div className="text-sm text-muted-foreground mt-1">
                      Quantidade: {order.quantity} unidades
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <Calendar className="size-5 text-muted-foreground mt-0.5" />
            <div>
              <div className="text-sm text-muted-foreground">Data de Entrega</div>
              <div className="font-medium">{formatDate(order.deliveryDate)}</div>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <DollarSign className="size-5 text-muted-foreground mt-0.5" />
            <div>
              <div className="text-sm text-muted-foreground">Valor Total</div>
              <div className="font-medium text-lg">{formatCurrency(order.price)}</div>
              {order.items && order.items.length > 1 ? (
                <div className="text-sm text-muted-foreground mt-1">
                  {order.items.length} itens no pedido
                </div>
              ) : (() => {
                const count = !order.items?.length
                  ? reconstructOrderProducts(order.productName || '', order.quantity, order.price, order.unitPrice).length
                  : 1;
                if (count > 1) {
                  return (
                    <div className="text-sm text-muted-foreground mt-1">
                      {count} itens no pedido
                    </div>
                  );
                }
                return (
                  <div className="text-sm text-muted-foreground mt-1">
                    {formatCurrency(typeof order.unitPrice === 'number' ? order.unitPrice : order.price / (order.quantity || 1))} por unidade
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Clock className="size-5 text-muted-foreground mt-0.5" />
            <div>
              <div className="text-sm text-muted-foreground">Criado em</div>
              <div className="font-medium">{formatDate(order.createdAt)}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
        <UserRoundCheck className="size-5 text-muted-foreground mt-0.5" />
        <div>
          <div className="text-sm text-muted-foreground">Criado por</div>
          <div className="font-medium">{createdByDisplay}</div>
        </div>
      </div>

      {order.source === 'alexa' && (
        <div className="flex items-center gap-2.5 p-3 rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-800 dark:text-sky-200 text-xs font-medium">
          <Mic className="size-4 text-sky-500 shrink-0" />
          <span>Pedido registrado por comando de voz via <strong>Alexa</strong></span>
        </div>
      )}

      {/* Permuta / Parceria */}
      {order.isExchange && (() => {
        const detail = getExchangeOrderCompensationDetail(order);
        const promisedItems = getExchangePromisedItems(order.exchangeItems);
        const receivedItems = getExchangeReceivedItems(order.exchangeItems);
        const cleanNotes = stripExchangeSettledMarker(order.exchangeNotes);
        return (
          <div className="flex items-start gap-3 p-4 bg-muted/40 rounded-lg border border-primary/20">
            <Repeat2 className="size-5 text-primary mt-0.5 shrink-0" />
            <div className="flex-1 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-sm font-medium text-foreground">
                  Permuta / Parceria
                </div>
                <Badge variant="outline" className="text-[11px] border-primary/30 bg-primary/5 text-primary">
                  {getCompensationStatusLabel(detail.status, detail.settlementType)}
                </Badge>
              </div>

              {detail.hasUnconfirmedLegacyItems && (
                <p className="text-xs text-amber-700 dark:text-amber-300 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5">
                  Itens antigos sem confirmação de recebimento estão listados como combinados. Confirme-os na tela de Permutas se já tiverem sido recebidos.
                </p>
              )}

              {promisedItems.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    Combinado (aguardando confirmação):
                  </p>
                  <div className="space-y-0.5">
                    {promisedItems.map((item, idx) => (
                      <div
                        key={`p-${idx}`}
                        className="flex items-center justify-between text-sm text-muted-foreground"
                      >
                        <span>
                          {item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name}
                        </span>
                        {item.value != null && item.value > 0 && (
                          <span className="text-xs tabular-nums">
                            {formatCurrency(item.quantity * item.value)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                  {detail.promisedTotal > 0 && (
                    <div className="flex justify-end border-t border-border/60 pt-1">
                      <span className="text-xs font-medium text-muted-foreground tabular-nums">
                        Total combinado: {formatCurrency(detail.promisedTotal)}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {receivedItems.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    Itens efetivamente recebidos:
                  </p>
                  <div className="space-y-0.5">
                    {receivedItems.map((item, idx) => (
                      <div
                        key={`r-${idx}`}
                        className="flex items-center justify-between text-sm text-foreground"
                      >
                        <span>
                          {item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name}
                        </span>
                        {item.value != null && item.value > 0 && (
                          <span className="text-xs tabular-nums font-medium">
                            {formatCurrency(item.quantity * item.value)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-end border-t border-border/60 pt-1">
                    <span className="text-xs font-semibold text-foreground tabular-nums">
                      Valor recebido: {formatCurrency(detail.receivedTotal)}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground border-t border-border/60 pt-1.5 tabular-nums">
                <span>Recebido: <strong className="text-foreground">{formatCurrency(detail.receivedTotal)}</strong></span>
                <span>
                  Saldo:{' '}
                  <strong className={detail.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}>
                    {detail.balance >= 0 ? '+' : ''}{formatCurrency(detail.balance)}
                  </strong>
                </span>
              </div>

              {cleanNotes && (
                <div className="text-sm text-muted-foreground">
                  {cleanNotes}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {order.notes && (
        <div className="flex items-start gap-3 p-4 bg-muted rounded-lg">
          <FileText className="size-5 text-muted-foreground mt-0.5" />
          <div className="flex-1">
            <div className="text-sm font-medium mb-1">Observações</div>
            <div className="text-sm text-muted-foreground">{order.notes}</div>
          </div>
        </div>
      )}

      {order.tags && order.tags.length > 0 && (
        <div className="flex items-start gap-3 p-4 bg-muted rounded-lg">
          <TagIcon className="size-5 text-muted-foreground mt-0.5" />
          <div className="flex-1">
            <div className="text-sm font-medium mb-2">Tags</div>
            <div className="flex flex-wrap gap-2">
              {order.tags.map((tag, index) => (
                <Badge
                  key={index}
                  className="border-0"
                  style={{
                    backgroundColor: tag.color,
                    color: getTextColor(tag.color),
                  }}
                >
                  {tag.name}
                </Badge>
              ))}
            </div>
          </div>
        </div>
      )}

      </>
      )}

      {showPayments && (
      <>
      {/* Informações de Pagamento */}
      {order.isExchange ? (
        <div className="border-t pt-4">
          <h3 className="font-medium text-sm mb-3">Informações de Pagamento</h3>
          <div className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm text-foreground">
            <span className="font-medium">Permuta — sem cobrança monetária</span>
          </div>
        </div>
      ) : order.payment && (
        <div className="border-t pt-4">
          <h3 className="font-medium text-sm mb-4">Informações de Pagamento</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Status:</span>
              <Badge
                className={`ml-2 inline-flex items-center gap-1 ${
                  order.payment.status === 'paid'
                    ? 'bg-green-100 text-green-800'
                    : order.payment.status === 'partial'
                    ? 'bg-yellow-100 text-yellow-800'
                    : 'bg-red-100 text-red-800'
                }`}
              >
                {order.payment.status === 'paid' ? (
                  <><CheckCircle2 className="size-3.5" /> Pago</>
                ) : order.payment.status === 'partial' ? (
                  <><Clock className="size-3.5" /> Parcial</>
                ) : (
                  <><AlertCircle className="size-3.5" /> Pendente</>
                )}
              </Badge>
            </div>
            {order.payment.method && (
              <div>
                <span className="text-muted-foreground">Método:</span>
                <span className="ml-2 font-medium">
                  {order.payment.method === 'pix'
                    ? 'Pix'
                    : order.payment.method === 'cash'
                    ? 'Dinheiro'
                    : order.payment.method === 'credit'
                    ? 'Cartão de Crédito'
                    : order.payment.method === 'debit'
                    ? 'Cartão de Débito'
                    : 'Transferência'}
                </span>
              </div>
            )}
            <div>
              <span className="text-muted-foreground">Valor Pago:</span>
              <span className="ml-2 font-medium text-green-600">
                {formatCurrency(order.payment.paidAmount)}
              </span>
            </div>
            {order.payment.remainingAmount > 0 && (
              <div>
                <span className="text-muted-foreground">Restante:</span>
                <span className="ml-2 font-medium text-orange-600">
                  {formatCurrency(order.payment.remainingAmount)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Custo Real */}
      {order.realCost != null && (
        <div className="flex items-start gap-3 p-4 bg-muted rounded-lg">
          <DollarSign className="size-5 text-muted-foreground mt-0.5" />
          <div className="flex-1">
            <div className="text-sm font-medium mb-1">Custo Real de Produção</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-muted-foreground">Custo real:</span>
                <span className="ml-2 font-medium">{formatCurrency(order.realCost)}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Margem:</span>
                <span
                  className={`ml-2 font-medium ${
                    order.price - order.realCost >= 0 ? 'text-green-600' : 'text-red-600'
                  }`}
                >
                  {formatCurrency(order.price - order.realCost)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {part === 'payments' && !order.payment && order.realCost == null && (
        <p className="text-sm text-muted-foreground">
          Sem informações de pagamento registradas para este pedido.
        </p>
      )}

      </>
      )}

      {showShipping && (
        <OrderShippingSection order={order} customer={customer} onOrderUpdated={onOrderUpdated} />
      )}
    </>
  );
}
