const { MCP_WIDGET_THEME_CSS } = require('./widgetTheme');

const ORDER_LIST_WIDGET_URI = 'ui://luisices/order-list/v2.html';
const ORDER_LIST_WIDGET_HTML = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pedidos</title>
<style>
  :root { color-scheme: light dark; font: 15px/1.5 var(--font-sans, system-ui, sans-serif); }
  body { margin:0; padding:16px; color:var(--text); background:transparent; }
  main { width:100%; max-width:780px; margin:0 auto; }
  header { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:14px; }
  h2 { margin:0; color:var(--text); font-size:20px; line-height:1.3; }
  #summary { margin:4px 0 0; color:var(--muted); font-size:13px; }
  #count { flex:none; padding:5px 10px; border:1px solid var(--border); border-radius:999px; background:var(--surface); color:var(--text); font-size:13px; font-weight:700; }
  #orders { display:grid; gap:10px; }
  .order { min-width:0; padding:14px; border:1px solid var(--border); border-radius:16px; background:var(--surface); }
  .top,.bottom { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .number { overflow-wrap:anywhere; color:var(--text); font-weight:750; }
  .status { flex:none; max-width:48%; padding:3px 9px; border:1px solid var(--border); border-radius:999px; background:var(--surface-raised); color:var(--muted); font-size:12px; line-height:1.4; }
  .status[data-status="pending"],.status[data-status="overdue"] { border-color:var(--warning-surface); color:var(--color-text-warning, var(--text)); }
  .status[data-status="in-progress"] { color:var(--accent); }
  .status[data-status="completed"] { color:var(--success); }
  .status[data-status="cancelled"] { color:var(--muted); }
  .product { margin:8px 0 2px; color:var(--text); font-weight:650; overflow-wrap:anywhere; }
  .customer { margin:0; color:var(--muted); font-size:13px; overflow-wrap:anywhere; }
  .bottom { margin-top:12px; padding-top:10px; border-top:1px solid var(--border); }
  .delivery { color:var(--muted); font-size:13px; }
  .amount { color:var(--text); font-weight:750; white-space:nowrap; }
  #notice { margin:12px 2px 0; color:var(--muted); font-size:13px; }
  #empty { padding:22px 14px; border:1px dashed var(--border); border-radius:16px; color:var(--muted); text-align:center; }
  @media(max-width:480px) { body { padding:12px; } .order { padding:12px; } .top,.bottom { gap:8px; } }
</style><style>${MCP_WIDGET_THEME_CSS}</style></head><body><main>
<header><div><h2>Pedidos</h2><p id="summary">Carregando sua lista…</p></div><span id="count" hidden></span></header>
<section id="orders" aria-live="polite" aria-label="Lista de pedidos"></section><p id="notice" hidden></p>
</main><script>
  const ordersNode=document.getElementById('orders'),summaryNode=document.getElementById('summary'),countNode=document.getElementById('count'),noticeNode=document.getElementById('notice');
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const date=value=>{if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(value||'')))return '';const [year,month,day]=value.split('-');return day+'/'+month+'/'+year};
  const labels={pending:'Pendente','in-progress':'Em produção',completed:'Concluído',delivered:'Entregue',overdue:'Em atraso',cancelled:'Cancelado'};
  const money=value=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(value)||0);
  function render(payload){const data=payload?.structuredContent||payload?.result?.structuredContent||payload;if(!data||!Array.isArray(data.orders)){summaryNode.textContent='Não foi possível carregar os pedidos.';ordersNode.innerHTML='<div id="empty">A resposta da consulta não contém uma lista de pedidos.</div>';return}
    const rows=data.orders;summaryNode.textContent=Number(data.totalFound)===1?'1 pedido encontrado':(Number(data.totalFound)||rows.length)+' pedidos encontrados';countNode.hidden=false;countNode.textContent=rows.length+' exibidos';
    if(!rows.length){ordersNode.innerHTML='<div id="empty">Nenhum pedido encontrado com esses filtros.</div>'}else{ordersNode.innerHTML=rows.map(order=>{const status=String(order.status||'').toLowerCase();const statusLabel=labels[status]||String(order.rawStatus||status||'Status não informado');const delivery=date(order.deliveryDate);const amount=Object.prototype.hasOwnProperty.call(order,'totalPrice')?'<strong class="amount">'+money(order.totalPrice)+'</strong>':'';return '<article class="order"><div class="top"><span class="number">'+esc(order.orderNumber||'Pedido')+'</span><span class="status" data-status="'+esc(status)+'">'+esc(statusLabel)+'</span></div><p class="product">'+esc(order.productName||order.productSummary||'Produto não informado')+'</p><p class="customer">'+esc(order.customerName||'Cliente não informado')+(order.quantity!=null?' · '+esc(order.quantity)+' un.':'')+'</p><div class="bottom"><span class="delivery">'+(delivery?'Entrega: '+delivery:'')+'</span>'+amount+'</div></article>'}).join('')}
    noticeNode.hidden=!data.hasMore;noticeNode.textContent=data.hasMore?'Há mais pedidos que correspondem a esta consulta. Refine os filtros ou aumente o limite para ver outros resultados.':'';
  }
  const pending=new Map();let rpcId=0;
  function rpc(method,params){const id=++rpcId;return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});parent.postMessage({jsonrpc:'2.0',id,method,params},'*')})}
  window.addEventListener('message',event=>{if(event.source!==parent)return;const message=event.data;if(!message||message.jsonrpc!=='2.0')return;if(message.id!==undefined&&pending.has(message.id)){const call=pending.get(message.id);pending.delete(message.id);message.error?call.reject(Error(message.error.message||'Falha na comunicação com o ChatGPT.')):call.resolve(message.result)}else if(message.method==='ui/notifications/tool-result')render(message.params||{})});
  rpc('ui/initialize',{appInfo:{name:'luisices-order-list',version:'2.0.0'},appCapabilities:{availableDisplayModes:['inline']},protocolVersion:'2026-01-26'}).then(()=>parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*')).catch(()=>{summaryNode.textContent='Não foi possível iniciar a lista de pedidos.'});
</script></body></html>`;

module.exports = { ORDER_LIST_WIDGET_URI, ORDER_LIST_WIDGET_HTML };
