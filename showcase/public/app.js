'use strict';
(() => {
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const icon = name => `<i data-lucide="${name}"></i>`;
const paint = () => window.lucide.createIcons();
const fmt = n => n.toLocaleString('en-US');
const diff = n => (n > 0 ? '+' : '') + fmt(n);
const clock = t => new Date(t).toTimeString().slice(0, 5);
const date = t => new Date(t).toLocaleDateString('zh-CN') + ' ' + clock(t);
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const client = uid();
const states = ['待接单','制作中','待取餐','已完成','已取消'];
const sugars = ['标准糖','少糖','无糖'], ices = ['正常冰','少冰','去冰'];
const amount = (i,n) => `${fmt(n)} <small>${s.items[i][1]}</small>`;
const photo = i => `<img src="/images/${s.menu[i][2]}.png" alt="${s.menu[i][0]}">`;
const chosen = active => active ? 'selected' : '';
const esc = str => str.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
const modal = $('#modal');
let s, view = 'all', busy = false, dragging = false, toastTimer, sorts = [];
let page = 'menu', sheet = '', spec, cart = [], cancelled = false, target;
let tab = 'stock', query = '', filter = '', zone = '', mode = 'summary';
let step = -1, playing = false, running = false, timer, scriptEvent = -1;
let resumeStatus = 0, wakeScene;
const show = message => {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 2700);
};
function refresh(next, live = true) {
  if (s && s.lastEvent.id === next.lastEvent.id && s.lastEvent.ts === next.lastEvent.ts) return;
  const prev = s;
  s = next;
  const event = s.lastEvent;
  if (event.stage === 'RESET' || (prev && event.id < prev.lastEvent.id)) {
    page = 'menu'; sheet = ''; spec = null; cart = []; cancelled = false; $('#query').value = '';
    modal.close();
  }
  if (prev && !running && event.id !== scriptEvent) clearScript();
  if (!dragging) render();
  if (!live || !prev || !event.id) return;
  if (s.stock[0] !== prev.stock[0]) $('#milk').classList.add('jump');
  if (s.metrics.completedAmount !== prev.metrics.completedAmount) $('#cash').classList.add('jump');
  for (const d of event.deltas) {
    const node = $(`[data-stock="${d.index}"]`);
    if (node) {
      node.classList.add('jump');
      if (d.index === 0) $('.stock-head span:nth-child(2)').dataset.change = diff(d.diff)+' mL';
    }
  }
  const route = { A_ORDER:'abc', A_CANCEL:'abc', B_STATUS:'ba', B_COMPLETE:'ba', C_STOCK:'c' }[event.stage];
  if (route) [...route].forEach((key,i) => {
    const el = $({a:'#customer',b:'#barista',c:'#warehouse'}[key]);
    el.animate([{backgroundPosition:'150% 0'},{backgroundPosition:'-50% 0'}],{pseudoElement:'::after',duration:1100,delay:i*260});
  });
}
async function send(action, body = {}) {
  const res = await fetch('/api/' + action, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...body,client,key:uid()})
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || '请求失败');
  if (!s || result.lastEvent.id > s.lastEvent.id) refresh(result);
  return result;
}
async function commit(action, data, done) {
  if (busy || running) return;
  busy = true;
  try {
    const result = await send(action,data);
    done?.(result);
    if (action==='orders' || data.to===4) {mobile(); board(); paint();}
    modal.close();
  } catch (e) { show(e.message); render(); }
  finally { busy = false; sorts.forEach(x=>x.option('disabled',false)); }
}
function render() {
  if (!s) return;
  const opened = s.open;
  $('#open').setAttribute('aria-checked',opened);
  $('#open').innerHTML = `<span></span>${opened?'营业中':'已打烊'}`;
  $('#pause').innerHTML = opened ? icon('pause')+'暂停接单' : icon('play')+'恢复接单';
  $('#metrics').innerHTML = `<div>鲜牛奶余量<strong id="milk">${amount(0,s.stock[0])}</strong></div>
    <div>已完成实收<strong id="cash">¥${fmt(s.metrics.completedAmount)}</strong></div>`;
  if (['all','a'].includes(view)) mobile();
  if (view === 'a') analysis();
  if (['all','b'].includes(view)) board();
  if (['all','c'].includes(view)) inventory();
  director();
  paint();
}
function changeView(name) {
  view = document.body.dataset.view = name;
  $$('nav button').forEach(b => b.classList.toggle('selected',b.dataset.view === name));
  if (view !== 'all') pause();
  render();
}
function ingredients(i) {
  return s.menu[i][3].flatMap((need,k) => need ? [{k,need,max:Math.floor(s.stock[k]/need)}] : []);
}
const capacity = i => Math.min(...ingredients(i).map(x=>x.max));
const price = lines => lines.reduce((total,l)=>total+l.qty*s.menu[l.product][1],0);
const cups = lines => lines.reduce((total,l)=>total+l.qty,0);
const counter = (qty,index) => `<div class="counter row">
  <button data-qty="-1" data-index="${index}" ${index<0 && qty===1?'disabled':''} aria-label="减少">${icon('minus')}</button>
  ${qty}<button data-qty="1" data-index="${index}" ${qty>=50?'disabled':''} aria-label="增加">${icon('plus')}</button></div>`;
const drinkLine = (l,i) => `<div class="drink-line row"><div><strong>${s.menu[l.product][0]}</strong>
  <small>${l.sugar} · ${l.ice}</small></div>${i==null?`<b>×${l.qty}</b>`:counter(l.qty,i)}</div>`;
function mobile() {
  const top = $('#screen')?.scrollTop || 0;
  $('#mobile').innerHTML = `<div class="mobile-nav row">
    <svg><use href="#seal"/></svg><strong>有间山</strong><small>${s.open?'01 店 · 自取':'已打烊'}</small>
    <button data-page="menu" class="${chosen(page==='menu')}">点单</button>
    <button data-page="orders" class="${chosen(page==='orders')}">订单</button></div>
    <div id="screen" class="scroll">${page==='menu'?menu():orders()}</div>
    ${page==='menu'?`<div class="bag row"><button data-do="cart" aria-label="购物袋">${icon('shopping-bag')}
      ${cart.length?`<b>${cups(cart)}</b>¥${price(cart)}`:'购物袋为空'}</button>
      <button class="gold" data-do="cart" ${!cart.length||!s.open?'disabled':''}>${s.open?'去结算':'暂停接单'}</button></div>`:''}`;
  $('#screen').scrollTop = top;
  if (sheet==='cancel' && !s.orders.some(o=>o.no===target && !o.status)) sheet='';
  drawSheet();
}
function menu() {
  return `<button class="poster" data-spec="0" ${!s.open?'disabled':''}>
    <span>当 季 推 荐</span><strong>桂花乌龙奶茶</strong><small>桂香入茶，乌龙回甘</small></button>
    <div class="menu-title row">门店精选<i></i><small>共 3 款</small></div>
    <div class="drinks">${s.menu.map(([name,p,,_,sub],i)=>`
      <button data-spec="${i}" ${!s.open||!capacity(i)?'disabled':''}>${photo(i)}
        <span><strong>${name}</strong><small>${sub}</small><b>¥${p}</b></span>
        ${capacity(i)?icon('plus'):'售罄'}</button>`).join('')}</div>`;
}
function orders() {
  return s.orders.map(o=>`<article class="order">
    <div class="row"><b>${o.no}</b><small>${clock(o.time)}</small><strong>${states[o.status]}</strong></div>
    ${o.status===4?`<p>${icon('undo-2')} 原料已退回原批次</p>`:`<div class="progress row">${states.slice(0,4).map((x,k)=>
      `<span class="${chosen(k<=o.status)}">${x}</span>`).join('')}</div>`}
    ${o.lines.map(l=>`<div class="order-product">${photo(l.product)}${drinkLine(l)}</div>`).join('')}
    <footer class="row">${o.cups} 杯　<b>¥${o.sum}</b>
      ${!o.status?`<button data-cancel="${o.no}">取消订单</button>`:''}</footer>
    </article>`).join('') || `<div class="empty">${icon('receipt-text')}还没有订单<button data-page="menu">去点单</button></div>`;
}
function drawSheet() {
  const root = $('#sheet');
  const entering = root.hidden;
  root.hidden = !sheet;
  if (!sheet) { root.innerHTML=''; return; }
  const options = (title,list,key) => `<h4>${title}</h4><div class="row options">${list.map(x=>
    `<button class="${chosen(x===spec[key])}" data-option="${key}" data-value="${x}">${x}</button>`).join('')}</div>`;
  let content;
  if (sheet==='spec') {
    const i = spec.product;
    content = `<div class="row spec">${photo(i)}<div><h3>${s.menu[i][0]}</h3><small>${s.menu[i][4]}</small></div></div>
      ${options('甜度',sugars,'sugar')}${options('冰量',ices,'ice')}
      <footer class="row"><b>¥${price([spec])}</b>${counter(spec.qty,-1)}</footer>
      <button class="primary" data-do="add" ${!s.open||spec.qty>capacity(i)?'disabled':''}>
        ${!s.open?'暂停接单':spec.qty>capacity(i)?'原料不足':'加入购物袋'}</button>`;
  } else if (sheet==='cart') {
    const scarce = s.items.findIndex((_,k)=>cart.reduce((n,l)=>n+s.menu[l.product][3][k]*l.qty,0)>s.stock[k]);
    content = `<h3>购物袋 · ${cups(cart)} 杯</h3>
      <div class="scroll">${cart.map(drinkLine).join('') || '<p>购物袋为空</p>'}</div>
      <button class="primary" data-do="order" ${!cart.length||scarce>=0||!s.open?'disabled':''}>
      ${!s.open?'暂停接单':scarce>=0?s.items[scarce][0]+'不足':'提交订单　¥'+price(cart)}</button>`;
  } else {
    content = `<h3>取消订单 ${target}？</h3><p>取消后，原料将退回原批次。</p>
      <button class="primary" data-do="return">确认取消</button>`;
  }
  root.innerHTML = `<div class="drawer ${entering?'entering':''}"><button class="plain close" data-do="close" aria-label="关闭">${icon('x')}</button>${content}</div>`;
}
function recipe(i) {
  const max = capacity(i);
  return `<article class="recipe">
    <div class="row">${photo(i)}<div><h3>${s.menu[i][0]}</h3><small>¥${s.menu[i][1]} / 杯</small></div>
      <div><small>可制作</small><strong>${fmt(max)} 杯</strong></div></div>
    <table><thead><tr><th>原料</th><th>每杯用量</th><th>可用库存</th><th>可供杯数</th></tr></thead>
    <tbody>${ingredients(i).map(({k,need,max:n})=>`<tr class="${chosen(n===max)}"><td>${s.items[k][0]}</td>
      <td>${amount(k,need)}</td><td>${amount(k,s.stock[k])}</td><td>${fmt(n)}</td></tr>`).join('')}</tbody></table>
    <p>${icon('leaf')} 制作上限取决于${ingredients(i).filter(x=>x.max===max).map(x=>s.items[x.k][0]).join('、')}的余量</p>
  </article>`;
}
function analysis() {
  $('#analysis').innerHTML = `<div class="section-head"><h2>配方与可制作杯数</h2>
    <button class="plain" data-view="all">${icon('minimize-2')}返回全景</button></div>
    <div class="scroll analysis-list">${s.menu.map(([name],i)=>`
      <button class="row" data-recipe="${i}">${photo(i)}<strong>${name}</strong>
        <span>可制作 <b>${fmt(capacity(i))}</b> 杯</span>${icon('chevron-right')}</button>`).join('')}
      ${recipe(spec?.product||0)}</div>`;
}
function ticket(o) {
  const active = o.status<3;
  return `<article class="ticket ${active?'active':''}" data-no="${o.no}">
    <header class="row">${active?icon('grip-vertical'):''}<b>${o.no}</b><small>${clock(o.time)}</small></header>
    ${o.lines.map(l=>drinkLine(l)).join('')}
    <footer class="row">${o.cups} 杯<b>¥${o.sum}</b></footer>
    ${active?`<button class="primary" data-next="${o.no}" data-to="${o.status+1}">${['接单制作','出杯叫号','确认取餐'][o.status]}${icon('arrow-right')}</button>`:''}
  </article>`;
}
function board() {
  sorts.forEach(x=>x.destroy()); sorts=[];
  const term = $('#query').value.trim().toUpperCase();
  const lanes = states.map((_,i)=>s.orders.filter(o=>o.status===i && o.no.includes(term)));
  const history = cancelled?4:3;
  const vacant = lanes.slice(0,3).every(list=>!list.length);
  $('#board').innerHTML = `<div class="work ${vacant?'vacant':''}">
    ${lanes.slice(0,3).map((list,i)=>`<div class="lane"><h3><i></i>${states[i]}<b>${list.length}</b></h3>
      <div class="scroll drop" data-lane="${i}">${list.map(ticket).join('')}</div></div>`).join('')}
    ${vacant?`<div class="waiting empty">${landscape()}<h3>${term?'没有匹配的进行中订单':s.open?'等待顾客下单':'已暂停接单'}</h3>
      <span>${term?'请核对单号':s.open?'新订单将实时显示在待接单区':'恢复接单后，顾客即可下单'}</span></div>`:''}
    </div>
    <div class="history row">${[3,4].map(i=>`<button data-history="${i}" class="${chosen(history===i)}">${states[i]} <b>${lanes[i].length}</b></button>`).join('')}
      <span>已出杯 <b>${s.metrics.completedCups}</b> 杯</span></div>
    <div class="archive drop scroll" data-lane="${history}">
      ${lanes[history].map(ticket).join('') || `<div class="empty">${icon('receipt-text')}暂无${states[history]}订单</div>`}
    </div>`;
  $$('.drop').forEach(el=>sorts.push(new window.Sortable(el,{
    disabled:running||busy,
    group:{name:'tickets',pull:true,put:(to,from,item)=>+to.el.dataset.lane===+from.el.dataset.lane+1 && +to.el.dataset.lane<=3 && item.classList.contains('active')},
    sort:false, animation:180, draggable:'.active', filter:'button', preventOnFilter:false,
    ghostClass:'ghost',forceFallback:true,fallbackOnBody:true,fallbackTolerance:5,
    onStart(e){
      dragging=true;
      const dest = +e.from.dataset.lane+1;
      if (dest===3 && cancelled) {
        const archive=$('.archive');
        archive.dataset.lane='3';
        archive.innerHTML='<div class="empty">松开确认取餐</div>';
        $('.history').classList.add('receiving');
      }
      $(`[data-lane="${dest}"]`).classList.add('receiving');
    },
    onEnd(e) {
      dragging=false;
      // Sortable may leave the placeholder in the last valid column after the pointer moves away.
      const point=e.originalEvent.changedTouches?.[0] || e.originalEvent;
      const drop=document.elementFromPoint(point.clientX,point.clientY)?.closest('[data-lane]');
      const to=Number(drop?.dataset.lane), id=e.item.dataset.no;
      const order=s.orders.find(o=>o.no===id);
      if (order && order.status===+e.from.dataset.lane && to===order.status+1 && to<=3) {
        cancelled=false;
        commit('status',{id,to});
      }
      queueMicrotask(render);
    }
  })));
}
function landscape() {
  const trees = [[76,98,47],[89,91,56],[98,102,39],[119,97,62],[140,111,42],[165,108,54],[303,65,78],[321,82,65],[338,98,53],[351,94,59],[371,84,77],[391,110,45]];
  return `<svg class="landscape" viewBox="0 0 460 217" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="fade"><stop stop-color="white" stop-opacity="0"/><stop offset=".22" stop-color="white"/><stop offset=".78" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>
      <mask id="fog"><rect width="460" height="217" fill="url(#fade)"/></mask>
    </defs>
    <g mask="url(#fog)">
      <circle cx="180" cy="63" r="31" fill="#e7b871" opacity=".82"/>
      <use href="#hills" x="-30" y="24" width="510" height="161"/>
      <path d="M0 125Q80 99 174 144Q262 164 360 120L460 114V201H0Z" fill="#dbe6dd"/>
      ${trees.map(([x,y,h])=>`<use href="#pine" x="${x}" y="${y}" width="${h*.48}" height="${h}" color="#426959" opacity="${h/95}"/>`).join('')}
      <g stroke="#395c4f" stroke-width="2" stroke-linejoin="round">
        <path d="M211 115h76v33h-76z" fill="#fbf7e9"/>
        <path d="M205 120q20-5 44-29 20 21 49 29z" fill="#628275"/>
        <path d="M194 111q16 5 26-10 30-14 29-23 2 10 30 23 10 15 26 10-20 10-56-10-29 19-55 10Z" fill="#365b50"/>
        <path d="M241 147v-21h14v21M217 127h16v9h-16zM264 127h16v9h-16z" fill="#688475"/>
        <path d="M225 127v9m47-9v9m-24-10v18m-47-23q18 6 48-8 28 14 50 8"/>
      </g>
      <path fill="#f8faf4" d="M0 125Q91 107 228 148Q300 124 460 132V219H0Z"/>
      <g stroke="#80a08c" stroke-width="4">
      ${Array.from({length:9},(_,i)=>`<path d="M0 ${126+i*9}Q${146-i*10} ${111+i*8} ${265-i*14} ${161+i*6}" />`).join('')}
      </g>
      <path fill="#f8faf4" d="M460 129Q300 105 110 209L460 215Z"/>
      <g stroke="#527a69" stroke-width="5">
      ${Array.from({length:9},(_,i)=>`<path d="M460 ${131+i*10}Q${306+i*7} ${106+i*11} ${111+i*21} 210"/>`).join('')}
      </g>
      <path fill="white" d="M0 172Q210 233 460 171V218H0Z"/>
    </g>
    <path stroke="#517366" stroke-width="1.6" stroke-linecap="round" d="M245 43q7-1 10 5 3-8 13-9m-3-12q5 0 7 4 2-6 9-7m-53 11q4 0 6 3 1-5 6-5"/>
  </svg>`;
}
const tabs = {stock:'物料库存',po:'采购收货',log:'出入库流水',batch:'批次效期',recipe:'饮品配方'};
const symbols = ['milk','coffee','leaf','sprout','cherry','flower-2','cup-soda','package'];
const byDate = (a,b)=>(a.days??Infinity)-(b.days??Infinity);
const days = b => b?.days==null?'—':`<span class="${b.days<=3?'soon':''}">剩 ${b.days} 天</span>`;
function groups() {
  const all = new Map();
  for (const l of s.log) {
    const key = [l.no,l.why,l.i].join(':');
    if (!all.has(key)) all.set(key,{...l,n:0,parts:[]});
    const g = all.get(key);
    g.n += l.n; g.parts.push(l);
  }
  return [...all.values()].sort((a,b)=>b.time-a.time || a.i-b.i);
}
function overview() {
  const recent = groups();
  const events = Array.from(new Set(recent.map(g=>g.no+g.why))).slice(0,15);
  return `<div class="watch">
    <h3>核心原料<span>近效期优先出库</span></h3>
    <div class="stock-head stock-row"><span>原料</span><span>实时余量</span><span>最早到期批次</span><span>效期</span></div>
    ${symbols.map((symbol,i)=>{
      const first = s.batches.filter(b=>b.i===i).sort(byDate)[0];
      return `<button class="stock-row" data-material="${i}"><span>${icon(symbol)}${s.items[i][0]}</span>
        <b data-stock="${i}">${amount(i,s.stock[i])}</b><span>${first?.batch||'—'}</span><span>${days(first)}</span></button>`;
    }).join('')}
    </div>
    <div class="ledger-head row"><h3>实时出入库</h3><button class="plain" data-tab="log">全部流水${icon('chevron-right')}</button></div>
    <div class="ledger scroll">${events.map(id=>{
      const list=recent.filter(g=>g.no+g.why===id);
      const g=list[0], incoming=g.n>0;
      return `<details><summary class="row">
        <i class="${incoming?'in':''}">${icon(incoming?'arrow-down-left':'arrow-up-right')}</i>
        <div><strong>${g.why}　${g.no}</strong><small>${clock(g.time)} · ${list.length} 种物料</small></div>
        <div>${s.items[g.i][0]} <b class="${incoming?'plus':''}">${diff(g.n)} ${s.items[g.i][1]}</b></div>${icon('chevron-down')}</summary>
        ${list.map(l=>`<p>${s.items[l.i][0]}　${diff(l.n)} ${s.items[l.i][1]}<small>${parts(l)}</small></p>`).join('')}</details>`;
    }).join('')}</div>`;
}
const parts = g => g.parts.map(l=>`${l.batch||'—'} (${diff(l.n)})`).join('、');
const table = (head,rows)=>`<div class="scroll table-wrap"><table><thead><tr>${head.split(' ').map(h=>`<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>
  ${!rows.length?'<div class="empty">没有匹配记录</div>':''}</div>`;
function select(id,options,current) {
  return `<select id="${id}" aria-label="${options[0]}">${options.map((o,i)=>`<option value="${i?o:''}" ${current===o?'selected':''}>${o}</option>`).join('')}</select>`;
}
const match = (i,...fields) => [s.items[i][0],...s.details[i].slice(0,3),...fields].join(' ').toLowerCase().includes(query.trim().toLowerCase());
const action = (act,i,title) => `<button data-act="${act}" data-i="${i}">${title}</button>`;
function inventory(searchOnly=false) {
  const root = $('#inventory');
  if(view==='all') { root.innerHTML=overview(); return; }
  $('#tabs').innerHTML=Object.entries(tabs).map(([k,v])=>`<button class="${chosen(tab===k)}" data-tab="${k}">${v}</button>`).join('');
  if (tab==='recipe') {
    root.innerHTML=`<div class="recipes scroll">${s.menu.map((_,i)=>recipe(i)).join('')}</div>`;
    return;
  }
  // Keep the search field mounted while composing Chinese text.
  const caret=document.activeElement.id==='find' ? $('#find').selectionStart : null;
  const offset=$('.table-wrap')?.scrollTop;
  let tools='',rows,head;
  if (tab==='stock') {
    const transit = s.items.map((_,i)=>s.po.reduce((sum,p)=>sum+(!p.done&&p.index===i?p.qty:0),0));
    tools=select('zone',['全部库区',...new Set(s.details.map(d=>d[0]))],zone)+select('filter',['全部物料','低于安全库存','有在途','配方原料'],filter);
    head='物料编号 物料名称 库区 货位 可用库存 安全库存 在途数量 操作';
    rows=s.items.map(([name,,qty,safe],i)=>{
      const [area,bin,code]=s.details[i];
      if (!match(i)||(zone&&area!==zone)||(filter==='低于安全库存'&&qty>=safe)||(filter==='有在途'&&!transit[i])||(filter==='配方原料'&&i>=8)) return null;
      return [code,name,area,bin,`<b class="${qty<safe?'soon':''}">${amount(i,qty)}</b>`,fmt(safe),fmt(transit[i]),
        action('buy',i,'订货')+action('count',i,'盘点')+action('waste',i,'报损')];
    }).filter(Boolean);
  } else if (tab==='po') {
    tools=select('filter',['全部采购单','在途','已入库'],filter);
    head='采购单号 物料 订货时间 采购量 状态 收货';
    rows=s.po.filter(p=>match(p.index,p.no)&&(!filter||(p.done?'已入库':'在途')===filter)).map(p=>[
      p.no,s.items[p.index][0],date(p.time),amount(p.index,p.qty),p.done?'已入库':'在途',
      p.done?date(p.done):action('receipt',p.no,'确认收货')]);
  } else if (tab==='log') {
    tools=select('filter',['全部类型',...new Set(s.log.map(l=>l.why))],filter)+
      `<div class="row"><button data-mode="summary" class="${chosen(mode==='summary')}">按单汇总</button>
      <button data-mode="detail" class="${chosen(mode==='detail')}">逐批明细</button></div>`;
    head='时间 单号 类型 物料 变动 结余 批次';
    rows=(mode==='summary'?groups():s.log).filter(l=>(!filter||l.why===filter)&&match(l.i,l.no,l.parts?parts(l):l.batch)).map(l=>[
      date(l.time),l.no,l.why,s.items[l.i][0],`<b class="${l.n>0?'plus':''}">${diff(l.n)} ${s.items[l.i][1]}</b>`,fmt(l.left),l.parts?parts(l):l.batch||'—']);
  } else {
    tools=select('filter',['全部效期','3 天内','7 天内','无固定效期'],filter);
    head='批号 物料 库区 剩余数量 入库日期 到期日期 剩余效期';
    rows=s.batches.filter(b=>match(b.i,b.batch)&&(!filter||(filter==='无固定效期'?b.days==null:b.days!=null&&b.days<=parseInt(filter))))
      .sort(byDate).map(b=>[b.batch,s.items[b.i][0],s.details[b.i][0],amount(b.i,b.qty),b.date,b.expiry||'—',days(b)]);
  }
  if (searchOnly) {
    $('.table-wrap').outerHTML=table(head,rows);
    $('.tools>span').textContent='共 '+rows.length+' 条';
    return;
  }
  root.innerHTML=`<div class="tools row"><label class="search">${icon('search')}<input id="find" type="search" placeholder="搜索物料、编号或单号" value="${esc(query)}"></label>
    ${tools}<span>共 ${rows.length} 条</span>
    ${['stock','po'].includes(tab)?`<button data-act="buy" data-i="0" class="primary">${icon('plus')}新建采购订货</button>`:''}</div>${table(head,rows)}`;
  if (caret!=null) { $('#find').focus(); $('#find').setSelectionRange(caret,caret); }
  $('.table-wrap').scrollTop=offset||0;
}
function switchTab(name,term='') {
  tab=name; query=term; zone=filter=''; mode='summary';
  $('#inventory').innerHTML='';
  changeView('c');
}
function popup(act,id) {
  if (playing) { pause(); director(); paint(); }
  const titles={buy:'新建采购订货',count:'库存盘点',waste:'原料报损',receipt:'确认收货',reset:'重置门店数据'};
  let contents;
  if(act==='reset') contents='<p>清空本次订单和库存变动，恢复初始库存及营业状态。</p>';
  else if(act==='receipt') {
    const p=s.po.find(x=>x.no===id);
    contents=`<p>${p.no} · ${s.items[p.index][0]}　${amount(p.index,p.qty)}</p><p>确认后将计入可用库存。</p>`;
  } else {
    const i=Number(id), [name,unit,qty,,lot]=s.items[i];
    contents=`<label>物料<select id="material">${s.items.map(([n],k)=>`<option value="${k}" ${k===i?'selected':''}>${n} · ${s.details[k][2]}</option>`).join('')}</select></label>
      <p>${name}可用库存　${amount(i,qty)}</p>
      <label>${{buy:'采购数量',count:'实盘数量',waste:'报损数量'}[act]}（${unit}）
      <input id="qty" type="number" required min="${act==='count'?0:1}" max="${act==='waste'?qty:1000000}" step="1" value="${act==='count'?qty:act==='buy'?lot:''}"></label>
      <input type="hidden" id="was" value="${qty}">`;
  }
  modal.innerHTML=`<form data-action="${act}" data-id="${id}"><h2>${titles[act]}</h2>${contents}
    <footer class="row"><button type="button" data-do="dismiss">取消</button>
    <button class="primary">${{reset:'确认重置',buy:'确认订货',waste:'确认报损',count:'确认盘点',receipt:'确认入库'}[act]}</button></footer></form>`;
  if (!modal.open) modal.showModal();
}
modal.onsubmit=e=>{
  e.preventDefault();
  const {action,id}=e.target.dataset;
  const body=action==='reset'?{}:action==='receipt'?{id}:{index:+id,qty:$('#qty').valueAsNumber,was:+$('#was').value};
  commit(action,body,result=>{
    show(result.message);
    if(action==='reset') {clearScript(); changeView('all');}
    if(action==='buy') switchTab('po');
  });
};
const scenes=['基准重置','双杯下单','出杯取餐','再下一单','取消退库'];
function director() {
  $('#script')?.setAttribute('aria-expanded',document.body.classList.contains('directing'));
  $('#director').innerHTML=`<div class="director-title">${icon('clapperboard')}<div>第 29 页<small>标准验收剧本</small></div></div>
    <button class="play primary" data-do="play" ${running&&!playing?'disabled':''}>${playing?icon('pause')+'暂停':icon('play')+(step===4?'重新连播':step>0?'继续连播':'自动连播')}</button>
    <div class="steps row">${scenes.map((x,i)=>`<button data-step="${i}" class="${i<step?'past':chosen(i===step)}" title="重放至${x}" ${running?'disabled':''}>
      <b>${i===0?icon('rotate-ccw'):i}</b>${x}</button>`).join('')}</div>
    <button data-do="next" ${running?'disabled':''}>${step===4?'重播':'下一步'}${icon(step===4?'rotate-ccw':'step-forward')}</button>
    <button class="plain" data-do="director" title="收起剧本" aria-label="收起剧本">${icon('chevron-down')}</button>`;
}
function pause() {
  clearTimeout(timer); playing=false;
  wakeScene?.();
}
function clearScript() { pause(); step=-1; scriptEvent=-1; resumeStatus=0; }
const line = product => ({product,qty:1,sugar:product?'标准糖':'少糖',ice:'正常冰'});
const delay = ms=>new Promise(resolve=>{
  const id=setTimeout(finish,ms);
  function finish() { clearTimeout(id); wakeScene=null; resolve(); }
  wakeScene=finish;
});
async function scene(i,fast) {
  async function run(action,body,milk,cash) {
    const next=await send(action,body);
    if (s.lastEvent.id!==next.lastEvent.id || next.stock[0]!==milk || next.metrics.completedAmount!==cash)
      throw Error('门店数据已变化，请重新开始剧本');
    scriptEvent=next.lastEvent.id;
  }
  if (i===0) await run('reset',{},168000,0);
  if (i===1) await run('orders',{lines:[line(0),line(1)]},167600,0);
  if (i===2) {
    const auto=playing;
    for (let to=resumeStatus+1;to<=3;to++) {
      await run('status',{id:'A001',to},167600,to===3?34:0);
      if (!fast && to<3) {
        if (!auto || playing) await delay(1350);
        if (auto && !playing) { resumeStatus=to; return; }
      }
    }
    resumeStatus=0;
  }
  if (i===3) await run('orders',{lines:[line(1)]},167400,34);
  if (i===4) await run('status',{id:'A002',to:4},167600,34);
}
async function advance(goal,replay=false) {
  if (running || busy) return;
  running=true;
  sheet=''; $('#query').value=''; cancelled=false;
  if(view!=='all') changeView('all');
  try {
    const continuing=resumeStatus && !replay && s.lastEvent.id===scriptEvent;
    if (continuing) goal=2;
    else resumeStatus=0;
    const restart=replay || step===-1 || goal<=step || s.lastEvent.id!==scriptEvent;
    const from = continuing ? 2 : (restart ? 0 : step+1);
    for (let i=from;i<=goal;i++) {
      step=i; page=i?'orders':'menu'; cancelled=i===4;
      render();
      await scene(i,i<goal);
      if ($('#screen')) $('#screen').scrollTop=0;
    }
    if (step===4) pause();
  } catch(e) {
    clearScript(); show(e.message);
  } finally {
    running=false; sorts.forEach(x=>x.option('disabled',false)); director(); paint();
    if (playing) timer=setTimeout(()=>advance(step+1),step===0?1600:3400);
  }
}
const actions={
  open:()=>commit('open',{value:!s.open}),
  reset:()=>popup('reset',''),
  close:()=>{sheet='';},
  dismiss:()=>modal.close(),
  cart:()=>{sheet='cart';},
  add:()=>{
    const prev=cart.find(l=>l.product===spec.product&&l.sugar===spec.sugar&&l.ice===spec.ice);
    if (prev && prev.qty+spec.qty>50) return show('同一规格最多 50 杯');
    if (prev) prev.qty+=spec.qty;
    else cart.push({...spec});
    sheet='';
  },
  order:()=>commit('orders',{lines:cart},()=>{cart=[];page='orders';sheet='';$('#screen').scrollTop=0;}),
  return:()=>commit('status',{id:target,to:4},()=>{sheet='';cancelled=true;}),
  director:()=>{
    document.body.classList.toggle('directing');
    if(!document.body.classList.contains('directing')) pause();
  },
  play:()=>{
    if(playing) pause();
    else { playing=true; advance(step===4?0:step+1); }
  },
  next:()=>{pause();advance(step===4?0:Math.max(1,step+1));}
};
document.addEventListener('click',ev=>{
  if (!s) return;
  if(ev.target.id==='sheet') {sheet=''; drawSheet(); return;}
  const btn=ev.target.closest('button');
  if (!btn || btn.closest('form') && btn.type==='submit') return;
  const d=btn.dataset;
  if (running && !['play','director'].includes(d.do)) return;
  if (d.view) return changeView(d.view);
  if (d.step) {pause(); return advance(+d.step,true);}
  if (d.tab) return switchTab(d.tab);
  if (d.material) return switchTab('batch',s.details[+d.material][2]);
  if (d.act) return popup(d.act,d.i);
  if (d.do) {
    if (['order','return','open','reset','dismiss'].includes(d.do)) return actions[d.do]();
    actions[d.do]();
    if (['director','play','next'].includes(d.do)) { director(); paint(); return; }
  }
  if (d.page) {page=d.page;$('#screen').scrollTop=0;}
  if (d.spec) {spec=line(+d.spec);sheet='spec';}
  if (d.recipe) {spec=line(+d.recipe);}
  if (d.option) spec[d.option]=d.value;
  if (d.qty) {
    const k=+d.index, l=k<0?spec:cart[k];
    l.qty+=Number(d.qty);
    if (!l.qty) cart.splice(k,1);
  }
  if (d.cancel) {sheet='cancel';target=d.cancel;}
  if (d.next) {
    cancelled=false;
    return commit('status',{id:d.next,to:+d.to});
  }
  if (d.history) cancelled=d.history==='4';
  if (d.mode) mode=d.mode;
  render();
});
document.addEventListener('input',e=>{
  if (e.target.id==='query') {board();paint();}
  if (e.target.id==='find') {query=e.target.value;inventory(true);}
});
document.addEventListener('change',e=>{
  const {id,value}=e.target;
  if (id==='material') return popup($('form',modal).dataset.action,value);
  if (id==='filter') filter=value;
  if (id==='zone') zone=value;
  if (['filter','zone'].includes(id)) {inventory();$('.table-wrap').scrollTop=0;paint();}
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && sheet && !modal.open) {sheet='';drawSheet();}
  if(e.shiftKey && e.key.toLowerCase()==='d' && !e.target.closest('input,textarea,select')) {
    e.preventDefault(); actions.director(); director(); paint();
  }
});
$('.brand')?.addEventListener('dblclick',()=>{ actions.director(); director(); paint(); });
if (new URLSearchParams(location.search).has('demo')) document.body.classList.add('directing');
function tick(){ $('#time').textContent=clock(Date.now()); }
tick(); setInterval(tick,10000);
async function connect() {
  try {
    const res=await fetch('/api/state?client='+client);
    if(res.ok) refresh(await res.json(),false);
  } catch { $('#offline').hidden=false; }
  const stream=new EventSource('/api/events');
  stream.addEventListener('state',ev=>{
    $('#offline').hidden=true;
    refresh(JSON.parse(ev.data));
  });
  stream.onerror=()=>{ $('#offline').hidden=false; };
}
connect();
})();
