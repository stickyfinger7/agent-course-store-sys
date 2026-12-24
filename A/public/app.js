/* 有间山 · 手机点单页（顾客端）前端
 * 从课程 HTML 内嵌的「有间山 · 门店系统」原型中拆出，只保留顾客手机点单相关界面与交互。
 * 数据接口由同目录 rules.js 在本机模拟：库存、下单、取消都会即时生效，刷新页面后重置。
 */
(() => {
  'use strict';

  const { items, menu, states, ices, sugars, calc } = rules;
  const $ = q => document.querySelector(q);
  const main = $('main'), modal = $('dialog');

  /* ---------- 通用工具（原样保留） ---------- */
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(14)), b => b.toString(16).padStart(2, '0')).join('');
  const time = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
  const btn = (text, k, v = '', cl = '', off = false) => '<button ' + (off ? 'disabled' : '') + ' class="' + cl + '" data-' + k + '="' + v + '">' + text + '</button>';
  const empty = t => '<div class="empty">' + t + '</div>';
  const line = l => menu[l.product][0] + ' × ' + l.qty + '<br><small>' + l.sugar + ' · ' + l.ice + '</small>';
  const glyph = path => '<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
  const bag = glyph('M4 7h16l1 14H3L4 7ZM8 10V6a4 4 0 0 1 8 0v4');
  const loc = glyph('M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0');
  const stamp = glyph('M1 18 9 5l5 8 3-5 6 10H1Zm6 0 4-6 4 6');

  /* ---------- 页面状态 ---------- */
  let s = rules.init();          // 离线演示或接口返回的最新状态
  const params = new URLSearchParams(location.search);
  const apiMode = params.has('api') || window.API_MODE === true;
  const apiRole = 'shop';
  const apiTimeout = 8000;
  const apiBase = params.get('apiBase') || './';
  const client = (() => {
    if (!apiMode) return uid();
    try {
      const old = sessionStorage.getItem('yjs.shop.client');
      if (old && /^[a-z0-9]{12,64}$/i.test(old)) return old;
      const next = uid();
      sessionStorage.setItem('yjs.shop.client', next);
      return next;
    } catch { return uid(); }
  })();
  let cart = [], busy = false, timer, pendingKey = uid();
  let pollTimer, syncGeneration = 0, latestRev = null, networkState = '离线演示';
  const pendingActions = new Map();
  let category = 0, tab = 0, panel = '', spec = null;

  const pic = i => 'images/' + i + '.png';

  function toast(t) {
    $('#toast').textContent = t;
    $('#toast').hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { $('#toast').hidden = true; }, 3200);
  }

  function stepper(n, i) {
    return '<div class="stepper">' + btn('−', i === null ? 'less' : 'minus', i, '', i === null && n <= 1) + n + btn('＋', i === null ? 'more' : 'plus', i, '', n >= 50) + '</div>';
  }

  /* ---------- 顾客点单页 ---------- */
  function customer() {
    const { sum, cups, usage } = calc(cart);
    const missing = items.filter((a, i) => usage[i] > s.stock[i]).map(x => x[0]);
    const categories = ['推荐', '奶茶', '咖啡', '果茶'];
    const choose = (arr, k) => '<div class="cho">' + arr.map((v, i) => btn(v, k, i, spec[k] === v ? 'on' : '')).join('') + '</div>';
    let sheet = '', content = '', base = '';

    const top = '<div class="phd"><strong>' + stamp + '有间山</strong><div>' + btn('点单', 'tab', 0, !tab ? 'chosen' : '') + btn('我的订单', 'tab', 1, tab ? 'chosen' : '') + '</div></div>';

    if (tab) {
      content = '<div class="tickets">' + (s.orders.map(o =>
        '<article><div class="between"><small>有间山 · 01 店　自取</small><b>' + states[o.status] + '</b></div>' +
        '<h1>' + o.no + '</h1><small>取餐号　·　' + time(o.time) + '</small>' +
        (o.status < 4 ? '<div class="progression">' + states.slice(0, 4).map((t, i) => '<span class="' + (i <= o.status ? 'done' : '') + '">' + t + '</span>').join('') + '</div>' : '') +
        o.lines.map(l => '<div class="bite"><img src="' + pic(l.product) + '"><div>' + line(l) + '</div><b>¥' + l.qty * menu[l.product][1] + '</b></div>').join('') +
        '<div class="between"><b>共 ' + o.cups + ' 杯　¥' + o.sum + '</b>' + (o.status === 0 ? btn('取消订单', 'cancel', o.no) : '') + '</div></article>'
      ).join('') || empty('这里还没有订单')) + btn('返回点单', 'tab', 0, 'backmenu') + '</div>';
    } else {
      content = '<div class="shopline"><div>' + loc + '<b>有间山 · 01 店</b></div><span>' + (s.open ? '到店自取' : '暂停接单') + (apiMode ? ' · ' + networkState : '') + '</span></div>' +
        '<div class="banner"><div><small>有 间 山　/　本 季 推 荐</small><h1>桂花乌龙奶茶</h1><p>先闻到桂花，再喝到乌龙。</p></div><img src="' + pic(0) + '"></div>' +
        '<div class="pgoods"><div class="cats">' + categories.map((c, i) => btn(c, 'cat', i, i === category ? 'active' : '')).join('') + '</div>' +
        '<div class="prods"><b>' + categories[category] + ' · ' + (category ? 1 : 3) + ' 款</b>' +
        menu.map(([name, price, img, r, sub], i) => {
          if (category && category !== i + 1) return '';
          const off = r.some((v, k) => v > s.stock[k]);
          return '<div class="prod"><img alt="' + name + '" src="' + pic(i) + '"><div><b>' + name + '</b><small>' + sub + '</small><div class="between"><strong>¥' + price + '</strong>' + btn(off ? '售罄' : '选规格', 'add', i, '', off || !s.open) + '</div></div></div>';
        }).join('') + '<p>全系列冰饮 · 到店凭号取餐</p></div></div>';

      base = '<div class="payline"><button data-cart><i>' + bag + '<em>' + cups + '</em></i><strong>¥' + sum + '</strong><small>' + (cups ? '查看购物袋' : '还没有选饮品') + '</small></button>' + btn(s.open ? '去结算' : '暂停接单', 'checkout', '', '', !cups || !s.open) + '</div>';

      if (panel === 'spec') {
        const [name, price] = menu[spec.product];
        sheet = '<div class="bite"><img src="' + pic(spec.product) + '"><div><h2>' + name + '</h2><strong>¥' + price + '</strong></div></div><b>甜度</b>' + choose(sugars, 'sugar') + '<b>冰量</b>' + choose(ices, 'ice') + '<div class="between"><b>杯数</b>' + stepper(spec.qty, null) + '</div>' + btn('加入购物袋　¥' + spec.qty * price, 'put', '', 'confirm');
      } else if (panel) {
        const check = panel === 'checkout';
        sheet = '<h2>' + (check ? '确认订单' : '购物袋') + '</h2><p>有间山 · 01 店　到店自取</p>' +
          cart.map((l, i) => '<div class="bite"><img src="' + pic(l.product) + '"><div>' + line(l) + '<br><b>¥' + l.qty * menu[l.product][1] + '</b></div>' + stepper(l.qty, i) + '</div>').join('') +
          '<div class="between"><b>共 ' + cups + ' 杯</b><strong>合计 ¥' + sum + '</strong></div>' +
          (missing.length ? '<p class="warn">' + missing.join('、') + '不足，请减少数量。</p>' : '') +
          '<small>门店内测 · 无需付款</small>' + btn(check ? '确认下单' : '去结算', check ? 'send' : 'checkout', '', 'confirm', !s.open || !cups || !!missing.length);
      }
    }

    return '<div class="mp">' + top + content + base + (sheet ? '<div class="shade" data-away></div><div class="sheet" role="dialog" aria-label="点单详情">' + btn('×', 'away', '', 'away') + sheet + '</div>' : '') + '</div>';
  }

  function paint() { main.innerHTML = customer(); }

  /* ---------- 确认弹窗（取消订单时使用） ---------- */
  function ask(title, html, action, fn) {
    modal.innerHTML = '<form><h2>' + title + '</h2>' + html + '<div class="between summary"><button type="button" data-close>返回</button><button class="primary">' + action + '</button></div></form>';
    modal.querySelector('form').onsubmit = e => { e.preventDefault(); fn(new FormData(e.target)); };
    modal.showModal();
  }

  function edit() { pendingKey = uid(); paint(); }

  function applyState(next) {
    if (!next || next.same) return false;
    if (Number.isInteger(next.rev) && latestRev !== null && next.rev < latestRev) return false;
    if (Number.isInteger(next.rev)) latestRev = next.rev;
    s = { ...s, ...next };
    return true;
  }
  function apiUrl(path, query = {}) {
    const url = new URL('api/' + path, new URL(apiBase, location.href));
    url.search = new URLSearchParams({ role: apiRole, client, ...query });
    return url;
  }
  async function requestApi(path, body, rev) {
    const query = rev === undefined ? {} : { rev: String(rev) };
    const response = await fetch(apiUrl(path, query), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store', signal: AbortSignal.timeout(apiTimeout)
    });
    let data;
    try { data = await response.json(); } catch { data = { error: '服务返回了无法解析的内容' }; }
    if (!response.ok || data.error) {
      const error = new Error(data.error || '请求失败（HTTP ' + response.status + '）');
      error.status = response.status; error.data = data; throw error;
    }
    networkState = '已连接';
    if (!data.same) applyState(data.state || data);
    return data;
  }
  async function sync(force = false) {
    if (!apiMode || (busy && !force)) return;
    const mark = ++syncGeneration;
    try {
      const data = await requestApi('state', undefined, force ? undefined : latestRev);
      if (mark !== syncGeneration || data.same) return;
      paint();
    } catch (error) {
      if (mark !== syncGeneration) return;
      networkState = error.name === 'TimeoutError' ? '连接超时' : '连接中断';
      if (force) toast(error.message || '无法连接订单服务');
      paint();
    }
  }
  async function send(op, data = {}) {
    if (busy) return;
    busy = true;
    syncGeneration++;
    const signature = JSON.stringify({ op, data });
    const key = op === 'orders' ? pendingKey : (pendingActions.get(signature) || uid());
    const payload = { ...data, key, client };
    if (apiMode) pendingActions.set(signature, payload);
    try {
      const result = apiMode ? await requestApi(op, payload) : { message: rules.run(s, op, payload) };
      if (apiMode && result.state) applyState(result.state);
      if (apiMode) pendingActions.delete(signature);
      if (op === 'orders') { tab = 1; panel = ''; cart = []; pendingKey = uid(); }
      if (modal.open) modal.close();
      toast(result.message || '操作成功');
      paint();
      return result;
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        toast('暂未收到确认，正在核对最新订单');
        await sync(true);
      } else {
        toast(error.message || '请求失败');
        if (error.status === 409 || error.status === 404) await sync(true);
      }
      paint();
      return null;
    } finally { busy = false; }
  }

  /* ---------- 交互事件（仅保留手机点单相关） ---------- */
  document.addEventListener('click', e => {
    const b = e.target.closest('button,[data-away]');
    if (!b || b.disabled || busy) return;
    const d = b.dataset;

    if ('close' in d) modal.close();
    if ('tab' in d) { tab = +d.tab; panel = ''; paint(); }
    if ('cat' in d) { category = +d.cat; paint(); }
    if ('away' in d) { panel = ''; paint(); }
    if ('cart' in d) { if (!cart.length) return toast('先选一杯饮品吧'); panel = 'cart'; paint(); }
    if ('checkout' in d) { panel = 'checkout'; paint(); }
    if ('add' in d) { spec = { product: +d.add, sugar: sugars[0], ice: ices[0], qty: 1 }; panel = 'spec'; paint(); }
    if ('more' in d || 'less' in d) { spec.qty += 'more' in d ? 1 : -1; paint(); }
    for (const k of ['sugar', 'ice']) if (k in d) { spec[k] = (k === 'sugar' ? sugars : ices)[+d[k]]; paint(); }
    if ('put' in d) {
      const same = cart.find(l => l.product === spec.product && l.sugar === spec.sugar && l.ice === spec.ice);
      if (same && same.qty + spec.qty > 50) return toast('每种规格限 50 杯');
      if (same) same.qty += spec.qty; else cart.push(spec);
      panel = '';
      edit();
    }
    if ('plus' in d) { cart[d.plus].qty++; edit(); }
    if ('minus' in d) { if (!--cart[d.minus].qty) cart.splice(+d.minus, 1); if (!cart.length) panel = ''; edit(); }
    if ('send' in d) send('orders', { lines: cart });
    if ('cancel' in d) ask('取消 ' + d.cancel + '？', '<p class="sub">取消后将退回这笔订单的全部原料。</p>', '确认取消', () => send('status', { id: d.cancel, to: 4 }));
  });

  document.addEventListener('keydown', e => { if (e.key === 'Escape' && panel) { panel = ''; paint(); } });

  paint();
  if (apiMode) {
    sync(true);
    pollTimer = setInterval(() => sync(false), 2000);
    window.addEventListener('beforeunload', () => clearInterval(pollTimer), { once: true });
  }
})();
