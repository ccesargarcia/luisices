const { MCP_WIDGET_THEME_CSS } = require('./widgetTheme');

const QUOTE_WIDGET_URI = 'ui://luisices/quote-form/v6.html';
function buildDeliveryDateUpdate(originalDate, submittedDate) {
  const original = String(originalDate || '');
  const submitted = String(submittedDate || '');
  return submitted === original
    ? { changed: false }
    : { changed: true, value: submitted || null };
}
function buildQuoteDraftModel(model, pendingArgs) {
  const quote = { ...(model?.quote || {}) };
  const draftFields = [
    'customerName', 'customerPhone', 'customerId', 'items', 'discount', 'discountType',
    'deliveryDate', 'deliveryType', 'deliveryAddress', 'validUntil', 'paymentCondition',
    'depositPercentage', 'paymentMethod', 'isExchange', 'exchangeNotes', 'tags', 'notes',
  ];
  for (const field of draftFields) {
    if (Object.prototype.hasOwnProperty.call(pendingArgs || {}, field)) {
      quote[field] = pendingArgs[field];
    }
  }
  return { ...model, quote };
}
function buildQuoteTagsFromInput(rawTags, input) {
  const names = String(input || '').split(',').map((name) => name.trim()).filter(Boolean);
  const original = Array.isArray(rawTags) ? rawTags : [];
  const originalNames = original.map((tag) => typeof tag === 'string' ? tag.trim() : String(tag?.name || '').trim());
  if (names.length === originalNames.length && names.every((name, index) => name === originalNames[index])) {
    return original;
  }
  return names.map((name) => {
    const existing = original.find((tag) => String(typeof tag === 'string' ? tag : tag?.name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase());
    return existing && typeof existing === 'object' ? { ...existing, name } : name;
  });
}

const QUOTE_WIDGET_HTML = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orçamento Luisices</title>
<style>
  :root { color-scheme:light dark; font:15px/1.5 Manrope,system-ui,sans-serif; }
  * { box-sizing:border-box; } body { margin:0;padding:16px;background:var(--canvas);color:var(--text); } main { max-width:780px;margin:auto; }
  h2 { margin:0;font-size:22px; } p { color:var(--muted);margin:6px 0 16px; } form,.stack { display:grid;gap:14px; } .section,.item { padding:14px;border:1px solid var(--border);border-radius:16px;background:var(--surface); }
  .section h3,.item h3 { margin:0 0 12px;font-size:17px; } .grid { display:grid;grid-template-columns:1fr 1fr;gap:12px; } label { display:grid;gap:6px;font-size:14px;font-weight:600; }
  input,select,textarea { width:100%;min-width:0;min-height:46px;padding:11px 12px;border:1px solid var(--border);border-radius:12px;background:rgb(27 22 25);color:var(--text);font:inherit; }
  textarea { min-height:74px;resize:vertical; } input[type="checkbox"] { width:22px;min-width:22px;height:22px;min-height:22px;padding:0;accent-color:var(--accent); } input::placeholder,textarea::placeholder { color:rgb(181 163 171);opacity:1; } :focus-visible { outline:2px solid var(--accent);outline-offset:2px; }
  .items { display:grid;gap:10px; } .item { padding:14px;background:rgb(45 39 42); } .item-head,.item-total,.summary { display:flex;justify-content:space-between;gap:12px;align-items:center; }
  .item-head { margin-bottom:12px; } .remove { min-height:44px;border:0;background:transparent;color:rgb(255 180 171);font:inherit; } .item-total { padding-top:10px;margin-top:10px;border-top:1px solid var(--border); }
  .summary { padding:14px;border:1px solid var(--border);border-radius:14px;background:rgb(45 39 42); } .summary strong { color:var(--accent);font-size:20px; }
  .actions { display:grid;grid-template-columns:1fr 1fr;gap:10px; } button { min-height:46px;padding:11px 14px;border:1px solid var(--border);border-radius:12px;background:rgb(45 39 42);color:var(--text);font:inherit;font-weight:700; }
  button.primary { background:var(--accent);border-color:var(--accent);color:var(--accent-text); } button:disabled { opacity:.6; } #message { min-height:20px;color:rgb(255 180 171); }
  .preview-row { display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border); } .notice { padding:12px;border-radius:12px;background:rgb(55 42 29);color:rgb(255 232 188); }
  @media(max-width:520px) { body { padding:14px; } .grid,.actions { grid-template-columns:1fr; } }
</style><style>${MCP_WIDGET_THEME_CSS}</style></head>
<body><main><h2 id="title">Orçamento</h2><p id="subtitle">Carregando os dados autorizados…</p><div id="app" class="stack" aria-live="polite"></div></main>
<script>
  const app=document.getElementById('app'), subtitle=document.getElementById('subtitle'), pending=new Map(); let requestId=0, model=null, pendingArgs=null, pendingDeliveryDate='', busy=false, originalQuoteId=null, originalDeliveryDate='';
  ${buildQuoteDraftModel.toString()}
  ${buildQuoteTagsFromInput.toString()}
  ${buildDeliveryDateUpdate.toString()}
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=v=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v)||0);
  const key=()=>globalThis.crypto?.randomUUID?.()||('quote-'+Date.now()+'-'+Math.random().toString(36).slice(2,12));
  function rpc(method,params){const id=++requestId;return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});parent.postMessage({jsonrpc:'2.0',id,method,params},'*')})}
  const call=(name,args)=>rpc('tools/call',{name,arguments:args});
  function dataOf(r){if(r?.isError)throw Error(r.content?.[0]?.text||'Não foi possível concluir a operação.');if(r?.structuredContent)return r.structuredContent;const t=r?.content?.find?.(x=>x.type==='text')?.text;try{return JSON.parse(t)}catch{throw Error(t||'Resposta inválida do Luisices.')}}
  function parseMoney(v){let s=String(v||'').trim().replace(/^R\\$\\s*/i,'').replace(/\\s/g,'');if(s.includes(',')&&s.includes('.'))s=s.replace(/\\./g,'').replace(',','.');else if(s.includes(','))s=s.replace(',','.');const n=Number(s);return Number.isFinite(n)&&n>=0?n:null}
  function renderForm(value){model=value||{mode:'create',quote:{}};const q=model.quote||{},quoteId=model.mode==='edit'?(q.id||q.quoteNumber):null;if(quoteId!==originalQuoteId){originalQuoteId=quoteId;originalDeliveryDate=model.mode==='edit'?String(q.deliveryDate||''):''}const items=Array.isArray(q.items)&&q.items.length?q.items:[{name:'',quantity:1,unitPrice:0}];document.getElementById('title').textContent=model.mode==='edit'?'Editar orçamento':'Novo orçamento';subtitle.textContent=model.mode==='edit'?(q.quoteNumber+' · '+(q.customerName||'Cliente')):'Preencha os dados e revise antes de salvar.';
    app.innerHTML='<form id="quote-form"><section class="section"><h3>Cliente</h3><div class="grid"><label>Nome do cliente *<input name="customerName" required maxlength="200" value="'+esc(q.customerName||'')+'"></label><label>Telefone / WhatsApp<input name="customerPhone" maxlength="50" value="'+esc(q.customerPhone||'')+'"></label></div></section><section class="section"><div class="item-head"><h3>Itens</h3><button id="add-item" type="button">+ Adicionar item</button></div><div id="items" class="items">'+items.map((it,i)=>itemHtml(it,i)).join('')+'</div></section><section class="section"><h3>Condições do orçamento</h3><div class="grid"><label>Desconto<input name="discount" inputmode="decimal" value="'+esc(q.discount??'')+'" placeholder="0,00"></label><label>Tipo do desconto<select name="discountType"><option value="percent" '+(q.discountType==='percent'?'selected':'')+'>Percentual</option><option value="fixed" '+(q.discountType==='fixed'?'selected':'')+'>Valor fixo (R$)</option></select></label><label>Prazo de entrega<input name="deliveryDate" type="date" value="'+esc(q.deliveryDate||'')+'"></label><label>Validade<input name="validUntil" type="date" value="'+esc(q.validUntil||'')+'"></label><label>Forma de entrega<select name="deliveryType"><option value="pickup" '+(q.deliveryType==='pickup'?'selected':'')+'>Retirada</option><option value="delivery" '+(q.deliveryType==='delivery'?'selected':'')+'>Entrega</option></select></label><label>Forma de pagamento<select name="paymentMethod"><option value="pix" '+(q.paymentMethod==='pix'?'selected':'')+'>PIX</option><option value="cartao" '+(q.paymentMethod==='cartao'?'selected':'')+'>Cartão</option><option value="dinheiro" '+(q.paymentMethod==='dinheiro'?'selected':'')+'>Dinheiro</option></select></label><label>Entrada (%)<input name="depositPercentage" type="number" min="0" max="100" value="'+esc(q.depositPercentage??50)+'"></label><label>Condições de pagamento<input name="paymentCondition" maxlength="300" value="'+esc(q.paymentCondition||'')+'"></label></div><label style="margin-top:12px">Endereço de entrega<input name="deliveryAddress" maxlength="500" value="'+esc(q.deliveryAddress||'')+'"></label><label style="margin-top:12px">Observações<textarea name="notes" maxlength="2000">'+esc(q.notes||'')+'</textarea></label></section><div class="summary"><span>Total estimado</span><strong id="total">'+money(q.totalPrice||0)+'</strong></div><div id="message" role="alert"></div><div class="notice">O orçamento será apresentado para revisão. Ele só será salvo depois da sua confirmação.</div><div class="actions"><button class="primary" type="submit">Revisar orçamento</button><button id="cancel" type="button">Cancelar</button></div></form>';
    app.innerHTML=app.innerHTML.replace('<div class="summary">','<label><span>Permuta / parceria</span><input name="isExchange" type="checkbox" '+(q.isExchange?'checked':'')+'></label><label>Observações da permuta<input name="exchangeNotes" maxlength="1000" value="'+esc(q.exchangeNotes||'')+'"></label><label>Tags (separadas por vírgula)<input name="tags" maxlength="1000" value="'+esc(Array.isArray(q.tags)?q.tags.map(tag=>typeof tag===\'string\'?tag:tag?.name||\'\').join(\', \'):\'\')+'"></label><div class="summary">');
    if(model.mode==='edit'){document.querySelector('[name="paymentMethod"]').closest('label').remove();document.querySelector('[name="depositPercentage"]').closest('label').remove();}
    const list=document.getElementById('items');document.getElementById('add-item').onclick=()=>{if(list.children.length>=10)return showError('O orçamento aceita até 10 itens.');list.insertAdjacentHTML('beforeend',itemHtml({name:'',quantity:1,unitPrice:0},list.children.length));bindItems();};bindItems();document.getElementById('quote-form').onsubmit=preview;document.getElementById('cancel').onclick=()=>{app.innerHTML='<div class="section">Formulário fechado. Nenhuma alteração foi salva.</div>';};}
  function itemHtml(it,i){return '<article class="item" data-item><div class="item-head"><h3>Item '+(i+1)+'</h3><button class="remove" type="button" data-remove aria-label="Remover item '+(i+1)+'">Remover</button></div><div class="grid"><label>Produto *<input data-name required maxlength="300" value="'+esc(it.name||'')+'" placeholder="Nome do produto"></label><label>Quantidade *<input data-qty type="number" min="1" max="10000" step="1" required value="'+esc(it.quantity||1)+'"></label><label>Preço unitário (R$)<input data-price inputmode="decimal" value="'+esc(it.unitPrice??0)+'" placeholder="0,00"></label><label class="gift"><span>Brinde</span><input data-gift type="checkbox" '+(it.isGift?'checked':'')+'></label></div><div class="item-total"><span>Subtotal</span><strong data-subtotal>'+money(Number(it.quantity||1)*Number(it.unitPrice||0))+'</strong></div></article>';}
  function bindItems(){document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>{if(document.querySelectorAll('[data-item]').length<=1)return showError('O orçamento precisa ter ao menos um item.');b.closest('[data-item]').remove();updateTotals();});document.querySelectorAll('[data-gift]').forEach(c=>{const price=c.closest('[data-item]').querySelector('[data-price]');price.disabled=c.checked;if(c.checked)price.value='0';c.onchange=()=>{price.disabled=c.checked;if(c.checked)price.value='0';updateTotals()}});document.querySelectorAll('[data-qty],[data-price]').forEach(el=>el.oninput=updateTotals);}
  function showError(m){const n=document.getElementById('message');if(n)n.textContent=m;}
  function updateTotals(){let sum=0;document.querySelectorAll('[data-item]').forEach(row=>{const q=Number(row.querySelector('[data-qty]').value)||0,p=row.querySelector('[data-gift]').checked?0:(parseMoney(row.querySelector('[data-price]').value)||0),s=q*p;sum+=s;row.querySelector('[data-subtotal]').textContent=money(s)});const f=document.getElementById('quote-form');if(f){const d=parseMoney(f.elements.discount.value)||0;const total=f.elements.discountType.value==='percent'?sum*(1-d/100):Math.max(0,sum-d);document.getElementById('total').textContent=money(total)}}
  function collect(){
    const f=document.getElementById('quote-form'),fd=new FormData(f);
    const items=[...document.querySelectorAll('[data-item]')].map(r=>({name:r.querySelector('[data-name]').value.trim(),quantity:Number(r.querySelector('[data-qty]').value),unitPrice:r.querySelector('[data-gift]').checked?0:parseMoney(r.querySelector('[data-price]').value),isGift:r.querySelector('[data-gift]').checked}));
    if(items.length<1||items.length>10||items.some(x=>!x.name||!Number.isSafeInteger(x.quantity)||x.quantity<1||x.unitPrice===null))throw Error('Confira os itens: informe produto, quantidade e preço válidos (de 1 a 10 itens).');
    const discount=fd.get('discount')?parseMoney(fd.get('discount')):0;
    if(discount===null||(fd.get('discountType')==='percent'&&discount>100))throw Error('O desconto deve ser válido e percentual não pode ultrapassar 100%.');
    const tags=buildQuoteTagsFromInput(model.quote.tags,fd.get('tags'));if(tags.length>20)throw Error('O orçamento aceita até 20 tags.');
    pendingDeliveryDate=String(fd.get('deliveryDate')||'');
    const a={customerName:String(fd.get('customerName')||'').trim(),customerPhone:String(fd.get('customerPhone')||''),customerId:model.quote.customerId||undefined,items,discount,discountType:fd.get('discountType'),deliveryType:fd.get('deliveryType'),isExchange:fd.get('isExchange')==='on',tags,confirmed:false,idempotencyKey:key()};
    if(model.mode==='edit'){
      a.quoteNumber=model.quote.id||model.quote.quoteNumber;const deliveryDateUpdate=buildDeliveryDateUpdate(originalDeliveryDate,fd.get('deliveryDate'));if(deliveryDateUpdate.changed)a.deliveryDate=deliveryDateUpdate.value;a.validUntil=fd.get('validUntil')||null;a.deliveryAddress=fd.get('deliveryAddress')||null;a.paymentCondition=fd.get('paymentCondition')||null;a.exchangeNotes=fd.get('exchangeNotes')||null;a.notes=fd.get('notes')||null;
    }else{
      const depositPercentage=Number(fd.get('depositPercentage'));if(!Number.isFinite(depositPercentage)||depositPercentage<0||depositPercentage>100)throw Error('A entrada deve estar entre 0% e 100%.');
      a.deliveryDate=fd.get('deliveryDate')||undefined;a.validUntil=fd.get('validUntil')||undefined;a.deliveryAddress=fd.get('deliveryAddress')||undefined;a.paymentCondition=fd.get('paymentCondition')||undefined;a.exchangeNotes=fd.get('exchangeNotes')||undefined;a.notes=fd.get('notes')||undefined;a.paymentMethod=fd.get('paymentMethod');
      a.depositPercentage=depositPercentage;a.status='draft';
    }
    return a;
  }
  async function preview(e){e.preventDefault();if(busy)return;try{pendingArgs=collect();busy=true;const r=dataOf(await call(model.mode==='edit'?'update_quote':'create_quote',pendingArgs));renderPreview(r)}catch(e){showError(e.message)}finally{busy=false}}
  function renderPreview(r){
    const p=r.previewData||r.preview||{},changes=p.changes||{},items=Array.isArray(changes.items)?changes.items:(Array.isArray(p.items)?p.items:pendingArgs.items),total=changes.totalPrice??p.totalPrice??r.totalPrice??model.quote.totalPrice??0;
    const discount=changes.discount??p.discount??pendingArgs.discount,discountType=changes.discountType??p.discountType??pendingArgs.discountType,discountText=discountType==='percent'?String(discount)+'%':money(discount);
    app.innerHTML='<section class="section"><h3>Confira o orçamento</h3><div class="preview-row"><span>Cliente</span><strong>'+esc(changes.customerName||p.customerName||pendingArgs.customerName)+'</strong></div>'+items.map(i=>'<div class="preview-row"><span>'+esc(i.name)+' · '+esc(i.quantity)+' un. × '+money(i.unitPrice)+'</span><strong>'+money(Number(i.quantity)*Number(i.unitPrice))+'</strong></div>').join('')+'<div class="preview-row"><span>Desconto</span><strong>'+esc(discountText)+'</strong></div><div class="preview-row"><span>Total</span><strong>'+money(total)+'</strong></div><div class="notice" style="margin-top:14px">Nada será gravado até você confirmar.</div><div id="message" role="alert"></div><div class="actions" style="margin-top:14px"><button class="primary" id="confirm">Confirmar e salvar</button><button id="back">Voltar para editar</button></div></section>';
    document.getElementById('back').onclick=()=>{model=buildQuoteDraftModel(model,{...pendingArgs,deliveryDate:pendingDeliveryDate||null});renderForm(model)};document.getElementById('confirm').onclick=confirmSave;
  }
  async function confirmSave(){if(!pendingArgs||busy)return;busy=true;const b=document.getElementById('confirm');b.disabled=true;try{const r=dataOf(await call(model.mode==='edit'?'update_quote':'create_quote',{...pendingArgs,confirmed:true}));app.innerHTML='<section class="section"><h3>Orçamento salvo</h3><p>'+esc(r.quoteNumber||r.message||'Concluído')+'</p></section>';subtitle.textContent='O orçamento foi salvo no Luisices.'}catch(e){showError(e.message);b.disabled=false}finally{busy=false}}
  window.addEventListener('message',e=>{if(e.source!==parent)return;const m=e.data;if(!m||m.jsonrpc!=='2.0')return;if(m.id!==undefined&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message||'Falha MCP')):p.resolve(m.result)}else if(m.method==='ui/notifications/tool-result'){const d=m.params?.structuredContent||m.params;if(d?.mode)renderForm(d);else if(d?.state)renderForm({mode:d.state==='editing'?'edit':'create',quote:d.quote||{}})}});
  rpc('ui/initialize',{appInfo:{name:'luisices-quote-form',version:'6.0.0'},appCapabilities:{availableDisplayModes:['inline','fullscreen']},protocolVersion:'2026-01-26'}).then(async initResult=>{parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');if(initResult?.hostContext?.availableDisplayModes?.includes('fullscreen')){try{await rpc('ui/request-display-mode',{mode:'fullscreen'})}catch(_){}}}).catch(e=>{app.textContent=e.message});
</script></body></html>`;

module.exports = { QUOTE_WIDGET_URI, QUOTE_WIDGET_HTML, buildQuoteDraftModel, buildQuoteTagsFromInput, buildDeliveryDateUpdate };
