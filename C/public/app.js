'use strict';

(() => {
  const $ = s => document.querySelector(s);
  const view = $('#view');
  const linkEl = $('#link');
  const revEl = $('#revBadge');
  const modal = $('#modal');
  const toastEl = $('#toast');

  const CLIENT_STORE_KEY = 'yjs_c_client';
  const ZONES = ['冷藏', '冷冻', '干货', '吧台', '包材', '清洁'];
  const TABS = [
    { id: 'stock', label: '物料库存' },
    { id: 'po', label: '采购收货' },
    { id: 'log', label: '出入库流水' },
    { id: 'batch', label: '在库批次' },
    { id: 'recipe', label: '饮品配方' },
  ];

  function randHex(bytes = 16) {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  let client = randHex(16);
  try {
    const saved = sessionStorage.getItem(CLIENT_STORE_KEY);
    if (saved && /^[A-Za-z0-9]{12,64}$/.test(saved)) {
      client = saved;
    } else {
      sessionStorage.setItem(CLIENT_STORE_KEY, client);
    }
  } catch {
    // sessionStorage unavailable
  }

  let state = null;
  let tab = 'stock';
  let zone = '';
  let query = '';
  let stockFilter = 'all'; // all | low | transit | recipe
  let poFilter = 'all'; // all | open | done
  let logMode = 'summary'; // detail | summary
  let logType = 'all'; // all | order | sales | in | waste | count
  let batchDaysFilter = 'all'; // all | 3 | 7 | expired
  let busy = false;
  let pollGen = 0;
  let toastTimer = null;
  let activeKey = null; // reused only when retrying exact same request after network uncertainty
  let activeSig = null;

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  const fmtNum = n => Number(n || 0).toLocaleString('zh-CN');
  const fmtMoney = cents => (Number(cents || 0) / 100).toFixed(2);
  const fmtShortDate = t => {
    if (!t) return '—';
    return new Date(t).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };

  function toast(msg, isErr = false) {
    toastEl.textContent = msg;
    toastEl.className = isErr ? 'err' : '';
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, isErr ? 4500 : 3000);
  }

  function setStatus(online, text) {
    linkEl.textContent = text;
    linkEl.className = online ? 'link-status' : 'link-status offline';
  }

  function apiUrl(action, extra = '') {
    return `api/${action}?client=${encodeURIComponent(client)}${extra}`;
  }

  function detailOf(i) {
    return state?.details?.[i] || ['—', '—', `YS${String(i + 1).padStart(3, '0')}`, 0, 0];
  }

  function itemOf(i) {
    return state?.items?.[i] || ['未知物料', '', 0, 0, 0];
  }

  function transitMap() {
    const map = new Map();
    for (const p of state?.po || []) {
      if (!p.done) map.set(p.index, (map.get(p.index) || 0) + p.qty);
    }
    return map;
  }

  function nextExpiryMap() {
    const map = new Map();
    for (const b of state?.batches || []) {
      if (b.qty > 0 && b.days !== null && b.days !== undefined) {
        const prev = map.get(b.i);
        if (prev === undefined || b.days < prev) map.set(b.i, b.days);
      }
    }
    return map;
  }

  function recipeIndices() {
    const set = new Set();
    for (const m of state?.menu || []) {
      (m[3] || []).forEach((v, i) => { if (v > 0) set.add(i); });
    }
    return set;
  }

  function matchItem(i, extra = '') {
    if (zone && detailOf(i)[0] !== zone) return false;
    if (!query) return true;
    const q = query.toLowerCase();
    const [name] = itemOf(i);
    const det = detailOf(i);
    const hay = [name, det[0], det[1], det[2], extra].join(' ').toLowerCase();
    return hay.includes(q);
  }

  function logCategory(entry) {
    const why = String(entry.why || '');
    const no = String(entry.no || '');
    if (why.includes('订单') || why.includes('取消') || /^A\d/.test(no)) return 'order';
    if (why.includes('销售领用') || /^XS/i.test(no)) return 'sales';
    if (why.includes('采购') || why.includes('入库') || /^(RK|CG|P)/i.test(no)) return 'in';
    if (why.includes('报损') || /^BS/i.test(no)) return 'waste';
    if (why.includes('盘点')) return 'count';
    return 'other';
  }

  async function sync(force = false) {
    if (busy) return;
    const gen = ++pollGen;
    const extra = force || !state ? '' : `&rev=${encodeURIComponent(state.rev)}`;
    try {
      const res = await fetch(apiUrl('state', extra), {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (gen !== pollGen) return;
      if (data.error) throw new Error(data.error);
      setStatus(true, '已连接 · 每 2 秒同步');
      if (!data.same) {
        state = data;
        revEl.textContent = `版本 ${state.rev}`;
        render();
      }
    } catch {
      if (gen === pollGen) {
        setStatus(false, '连接中断 · 重试中');
      }
    }
  }

  function keyFor(sig) {
    if (activeSig === sig && activeKey) return activeKey;
    activeSig = sig;
    activeKey = randHex(16);
    return activeKey;
  }

  function resetActionKey() {
    activeSig = null;
    activeKey = null;
  }

  async function submitAction(action, body, { onError, onDone } = {}) {
    if (busy) return;
    busy = true;
    pollGen++;
    const sig = `${action}:${JSON.stringify(body)}`;
    const payload = { ...body, key: keyFor(sig) };
    try {
      const res = await fetch(apiUrl(action), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        // Server responded deterministically (e.g. 400 / 409): next attempt should get a new key if params change
        if (res.status >= 400 && res.status < 500) resetActionKey();
        const msg = data.error || `请求失败 (${res.status})`;
        if (onError) onError(msg, res.status);
        toast(msg, true);
        if (res.status === 409) {
          busy = false;
          await sync(true);
        }
        return;
      }
      resetActionKey();
      state = data;
      revEl.textContent = `版本 ${state.rev}`;
      setStatus(true, '已连接 · 每 2 秒同步');
      if (onDone) onDone();
      toast(data.message || '操作已完成');
      render();
    } catch {
      const msg = '未收到确认，若重试将沿用同一请求标识防止重复执行。';
      if (onError) onError(msg, 0);
      toast(msg, true);
    } finally {
      busy = false;
    }
  }

  function renderStats(tMap) {
    const items = state.items;
    const stock = state.stock;
    const lowCount = items.filter((it, i) => stock[i] <= it[3]).length;
    const openPoCount = (state.po || []).filter(p => !p.done).length;
    const nearBatches = (state.batches || []).filter(b => b.qty > 0 && b.days !== null && b.days <= 3).length;
    const activeBatches = (state.batches || []).filter(b => b.qty > 0).length;

    const cards = [
      {
        id: 'card-stock',
        title: '管理物料',
        value: `${items.length} 种`,
        sub: `${ZONES.length} 个库区 · ${activeBatches} 个在库批次`,
        alert: false,
        active: tab === 'stock' && stockFilter === 'all',
        act: 'go-all',
      },
      {
        id: 'card-low',
        title: '低库存预警',
        value: `${lowCount} 种`,
        sub: '可用量低于或等于预警线',
        alert: lowCount > 0,
        active: tab === 'stock' && stockFilter === 'low',
        act: 'go-low',
      },
      {
        id: 'card-po',
        title: '采购在途',
        value: `${openPoCount} 笔`,
        sub: openPoCount ? `涉及 ${tMap.size} 种物料，收货后入库` : '当前无在途采购单',
        alert: false,
        active: tab === 'po' && poFilter === 'open',
        act: 'go-po',
      },
      {
        id: 'card-batch',
        title: '临期批次',
        value: `${nearBatches} 批`,
        sub: nearBatches ? '3 天内到期或已到期' : '暂无 3 天内临期批次',
        alert: nearBatches > 0,
        active: tab === 'batch' && batchDaysFilter === '3',
        act: 'go-near',
      },
    ];

    return `<div class="stats">${cards.map(c => `
      <button type="button" class="stat-card${c.alert ? ' alert' : ''}${c.active ? ' active-card' : ''}" data-stat="${c.act}">
        <small>${c.title}</small>
        <b>${c.value}</b>
        <span>${c.sub}</span>
      </button>`).join('')}
    </div>`;
  }

  function renderTabs() {
    const lowCount = state.items.filter((it, i) => state.stock[i] <= it[3]).length;
    const openPoCount = (state.po || []).filter(p => !p.done).length;
    const counts = {
      stock: lowCount ? { n: lowCount, bad: true } : { n: state.items.length, bad: false },
      po: { n: openPoCount, bad: false },
      log: { n: Math.min((state.log || []).length, 300), bad: false },
      batch: { n: (state.batches || []).filter(b => b.qty > 0).length, bad: false },
      recipe: { n: (state.menu || []).length, bad: false },
    };

    return `<div class="tabs" role="tablist">${TABS.map(t => {
      const c = counts[t.id];
      return `<button type="button" role="tab" aria-selected="${tab === t.id}" class="${tab === t.id ? 'on' : ''}" data-tab="${t.id}">
        ${t.label}<span class="tab-count${c.bad ? ' bad' : ''}">${c.n}</span>
      </button>`;
    }).join('')}</div>`;
  }

  function renderFilterBar() {
    if (tab === 'recipe') return '';
    const ph = tab === 'po' ? '搜采购单号、物料名或货位'
      : tab === 'log' ? '搜单号如 A001、物料名或批号'
      : tab === 'batch' ? '搜批号、物料名或货位'
      : '搜物料名、编码或货位';

    let right = '';
    if (tab === 'stock') {
      right = `<div class="chips">
        ${chip('all', '全部', stockFilter, 'stock-filter')}
        ${chip('low', '仅看低库存', stockFilter, 'stock-filter')}
        ${chip('transit', '仅有在途', stockFilter, 'stock-filter')}
        ${chip('recipe', '配方原料', stockFilter, 'stock-filter')}
      </div>`;
    } else if (tab === 'po') {
      right = `<div class="chips">
        ${chip('all', '全部', poFilter, 'po-filter')}
        ${chip('open', '在途待收', poFilter, 'po-filter')}
        ${chip('done', '已收货', poFilter, 'po-filter')}
      </div>`;
    } else if (tab === 'log') {
      right = `<div class="row">
        <div class="seg">
          <button type="button" class="${logMode === 'summary' ? 'on' : ''}" data-logmode="summary">按单号汇总</button>
          <button type="button" class="${logMode === 'detail' ? 'on' : ''}" data-logmode="detail">逐批明细</button>
        </div>
        <select id="logType" aria-label="流水类型">
          ${[['all', '全部类型'], ['order', '现场订单'], ['sales', '销售领用'], ['in', '采购入库'], ['waste', '报损'], ['count', '盘点']].map(
            ([v, label]) => `<option value="${v}"${logType === v ? ' selected' : ''}>${label}</option>`
          ).join('')}
        </select>
      </div>`;
    } else if (tab === 'batch') {
      right = `<div class="chips">
        ${chip('all', '全部批次', batchDaysFilter, 'batch-filter')}
        ${chip('3', '3 天内到期', batchDaysFilter, 'batch-filter')}
        ${chip('7', '7 天内到期', batchDaysFilter, 'batch-filter')}
        ${chip('expired', '已到期', batchDaysFilter, 'batch-filter')}
      </div>`;
    }

    return `<div class="toolbar">
      <div class="row">
        <select id="zoneSel" aria-label="库区筛选">
          <option value="">全部库区</option>
          ${ZONES.map(z => `<option value="${z}"${zone === z ? ' selected' : ''}>${z}</option>`).join('')}
        </select>
        <input id="queryInput" class="search-input" type="search" maxlength="32" placeholder="${ph}" value="${esc(query)}">
        <button type="button" data-reset>重置</button>
      </div>
      ${right}
    </div>`;
  }

  function chip(val, label, current, attr) {
    return `<button type="button" class="${current === val ? 'on' : ''}" data-${attr}="${val}">${label}</button>`;
  }

  function renderStockTable(tMap) {
    const expMap = nextExpiryMap();
    const recSet = recipeIndices();
    const rows = [];

    state.items.forEach(([name, unit, , limit, suggest], i) => {
      if (!matchItem(i)) return;
      const qty = state.stock[i];
      const isLow = qty <= limit;
      const transit = tMap.get(i) || 0;
      if (stockFilter === 'low' && !isLow) return;
      if (stockFilter === 'transit' && transit <= 0) return;
      if (stockFilter === 'recipe' && !recSet.has(i)) return;

      const [z, loc, code] = detailOf(i);
      const minDays = expMap.get(i);
      let statusTag = isLow ? '<span class="tag bad">需补货</span>' : '<span class="tag">正常</span>';
      if (minDays !== undefined && minDays < 0) {
        statusTag += ' <span class="tag bad">含已到期</span>';
      } else if (minDays !== undefined && minDays <= 3) {
        statusTag += ` <span class="tag bad">最短 ${minDays} 天</span>`;
      }

      rows.push(`<tr>
        <td><span class="mat-name">${esc(name)}</span>${recSet.has(i) ? ' <span class="tag info">配方</span>' : ''}</td>
        <td>${esc(z)} · <span class="mono muted">${esc(loc)}</span></td>
        <td class="mono muted">${esc(code)}</td>
        <td class="num"><b>${fmtNum(qty)}</b> ${esc(unit)}</td>
        <td class="num muted">${fmtNum(limit)}</td>
        <td class="num">${transit > 0 ? `<button type="button" class="link-btn" data-jump-po="${esc(name)}">${fmtNum(transit)}</button>` : '<span class="muted">0</span>'}</td>
        <td class="num muted">${fmtNum(suggest)}</td>
        <td>${statusTag}</td>
        <td class="actions">
          <button type="button" class="sm" data-buy="${i}">订货</button>
          <button type="button" class="sm" data-count="${i}">盘点</button>
          <button type="button" class="sm danger" data-waste="${i}">报损</button>
        </td>
      </tr>`);
    });

    const body = rows.length
      ? `<table>
          <thead><tr>
            <th>物料</th><th>库区与货位</th><th>编码</th>
            <th class="num">在库可用</th><th class="num">预警线</th>
            <th class="num">采购在途</th><th class="num">建议订货</th>
            <th>状态</th><th class="num">操作</th>
          </tr></thead>
          <tbody>${rows.join('')}</tbody>
        </table>`
      : '<div class="empty">没有匹配的物料，请调整筛选条件。</div>';

    return `<div class="panel">
      <div class="table-scroll">${body}</div>
      <div class="table-foot">
        <span>显示 ${rows.length} / ${state.items.length} 种物料</span>
        <span>在途量不计入可用库存，确认收货后才入库</span>
      </div>
    </div>`;
  }

  function renderPoTable() {
    const rows = (state.po || []).filter(p => {
      if (poFilter === 'open' && p.done) return false;
      if (poFilter === 'done' && !p.done) return false;
      return matchItem(p.index, p.no);
    });

    const htmlRows = rows.map(p => {
      const [name, unit] = itemOf(p.index);
      const [z, loc] = detailOf(p.index);
      const isDone = Boolean(p.done);
      return `<tr>
        <td class="mono"><b>${esc(p.no)}</b></td>
        <td><span class="mat-name">${esc(name)}</span></td>
        <td class="muted">${esc(z)} · <span class="mono">${esc(loc)}</span></td>
        <td class="num">${fmtNum(p.qty)} ${esc(unit)}</td>
        <td class="muted">${fmtShortDate(p.time)}</td>
        <td>${isDone ? '<span class="tag">已收货</span>' : '<span class="tag bad">在途</span>'}</td>
        <td class="muted">${isDone ? fmtShortDate(p.done) : '—'}</td>
        <td class="actions">${isDone
          ? '<span class="muted">已入库</span>'
          : `<button type="button" class="sm primary" data-receive="${esc(p.no)}">确认收货</button>`}
        </td>
      </tr>`;
    }).join('');

    const body = rows.length
      ? `<table>
          <thead><tr>
            <th>采购单号</th><th>物料</th><th>目标库区</th>
            <th class="num">数量</th><th>订货时间</th><th>状态</th>
            <th>收货时间</th><th class="num">操作</th>
          </tr></thead>
          <tbody>${htmlRows}</tbody>
        </table>`
      : '<div class="empty">没有匹配的采购单。</div>';

    return `<div class="panel">
      <div class="table-scroll">${body}</div>
      <div class="table-foot">
        <span>共 ${rows.length} 笔 · 在途 ${(state.po || []).filter(p => !p.done).length} 笔</span>
        <span>同一采购单仅允许确认收货一次</span>
      </div>
    </div>`;
  }

  function renderLogTable() {
    const recent = (state.log || []).slice(0, 300);
    const filtered = recent.filter(a => {
      if (logType !== 'all' && logCategory(a) !== logType) return false;
      return matchItem(a.i, `${a.no || ''} ${a.batch || ''} ${a.why || ''}`);
    });

    if (logMode === 'summary') {
      const groups = new Map();
      for (const a of filtered) {
        const gKey = `${a.no || ''}|${a.i}|${a.why || ''}`;
        if (!groups.has(gKey)) {
          groups.set(gKey, {
            no: a.no || '—',
            i: a.i,
            why: a.why || '—',
            sum: 0,
            time: a.time,
            left: a.left,
            batches: [],
          });
        }
        const g = groups.get(gKey);
        g.sum += Number(a.n || 0);
        if (a.time >= g.time) {
          g.time = a.time;
          g.left = a.left;
        }
        if (a.batch) g.batches.push(`${a.batch}: ${a.n > 0 ? '+' : ''}${a.n}`);
      }
      const list = Array.from(groups.values()).sort((a, b) => b.time - a.time);

      const body = list.length
        ? `<table>
            <thead><tr>
              <th>时间</th><th>单号</th><th>原因</th><th>物料</th>
              <th class="num">批次数</th><th>涉及批次</th>
              <th class="num">汇总变动</th><th class="num">最近结余</th>
            </tr></thead>
            <tbody>${list.map(g => {
              const [name, unit] = itemOf(g.i);
              const cls = g.sum > 0 ? 'pos' : g.sum < 0 ? 'neg' : 'muted';
              return `<tr>
                <td class="muted">${fmtShortDate(g.time)}</td>
                <td class="mono"><b>${esc(g.no)}</b></td>
                <td>${esc(g.why)}</td>
                <td><span class="mat-name">${esc(name)}</span></td>
                <td class="num">${g.batches.length || 1}</td>
                <td><div class="batch-list">${g.batches.length
                  ? g.batches.map(b => `<span class="batch-pill">${esc(b)}</span>`).join('')
                  : '<span class="muted">—</span>'}</div></td>
                <td class="num"><span class="${cls}">${g.sum > 0 ? '+' : ''}${fmtNum(g.sum)} ${esc(unit)}</span></td>
                <td class="num">${fmtNum(g.left)} ${esc(unit)}</td>
              </tr>`;
            }).join('')}</tbody>
          </table>`
        : '<div class="empty">没有匹配的流水记录。</div>';

      return `<div class="panel">
        <div class="table-scroll">${body}</div>
        <div class="table-foot">
          <span>按单号与物料汇总为 ${list.length} 行（源数据 ${filtered.length} / ${recent.length} 条）</span>
          <span>一次领用跨多个批次时，此处自动合并扣减量</span>
        </div>
      </div>`;
    }

    const body = filtered.length
      ? `<table>
          <thead><tr>
            <th>时间</th><th>单号</th><th>原因</th><th>物料</th>
            <th>批号</th><th class="num">变动</th><th class="num">结余</th>
          </tr></thead>
          <tbody>${filtered.map(a => {
            const [name, unit] = itemOf(a.i);
            const cls = a.n > 0 ? 'pos' : a.n < 0 ? 'neg' : 'muted';
            return `<tr>
              <td class="muted">${fmtShortDate(a.time)}</td>
              <td class="mono"><b>${esc(a.no || '—')}</b></td>
              <td>${esc(a.why || '—')}</td>
              <td><span class="mat-name">${esc(name)}</span></td>
              <td class="mono muted">${esc(a.batch || '—')}</td>
              <td class="num"><span class="${cls}">${a.n > 0 ? '+' : ''}${fmtNum(a.n)}</span></td>
              <td class="num">${fmtNum(a.left)} ${esc(unit)}</td>
            </tr>`;
          }).join('')}</tbody>
        </table>`
      : '<div class="empty">没有匹配的流水记录。</div>';

    return `<div class="panel">
      <div class="table-scroll">${body}</div>
      <div class="table-foot">
        <span>显示 ${filtered.length} / ${recent.length} 条最近流水</span>
        <span>按时间倒序展示，可切换「按单号汇总」合并跨批记录</span>
      </div>
    </div>`;
  }

  function renderBatchTable() {
    const list = (state.batches || [])
      .filter(b => {
        if (b.qty <= 0) return false;
        if (batchDaysFilter === '3' && (b.days === null || b.days === undefined || b.days > 3)) return false;
        if (batchDaysFilter === '7' && (b.days === null || b.days === undefined || b.days > 7)) return false;
        if (batchDaysFilter === 'expired' && (b.days === null || b.days === undefined || b.days >= 0)) return false;
        return matchItem(b.i, b.batch);
      })
      .sort((a, b) => {
        const da = a.days === null || a.days === undefined ? 999999 : a.days;
        const db = b.days === null || b.days === undefined ? 999999 : b.days;
        return da - db;
      });

    const body = list.length
      ? `<table>
          <thead><tr>
            <th>物料</th><th>库区与货位</th><th>批号</th>
            <th class="num">在库余量</th><th>入账日</th><th>到期日</th><th>剩余天数</th>
          </tr></thead>
          <tbody>${list.map(b => {
            const [name, unit] = itemOf(b.i);
            const [z, loc] = detailOf(b.i);
            let dayTag = '<span class="muted">不设效期</span>';
            if (b.days !== null && b.days !== undefined) {
              if (b.days < 0) dayTag = '<span class="tag bad">已到期</span>';
              else if (b.days <= 3) dayTag = `<span class="tag bad">${b.days} 天</span>`;
              else if (b.days <= 7) dayTag = `<span class="tag info">${b.days} 天</span>`;
              else dayTag = `<span class="tag neutral">${b.days} 天</span>`;
            }
            return `<tr>
              <td><span class="mat-name">${esc(name)}</span></td>
              <td class="muted">${esc(z)} · <span class="mono">${esc(loc)}</span></td>
              <td class="mono">${esc(b.batch)}</td>
              <td class="num"><b>${fmtNum(b.qty)}</b> ${esc(unit)}</td>
              <td class="muted">${esc(b.date || '—')}</td>
              <td class="muted">${esc(b.expiry || '—')}</td>
              <td>${dayTag}</td>
            </tr>`;
          }).join('')}</tbody>
        </table>`
      : '<div class="empty">没有匹配的在库批次。</div>';

    return `<div class="panel">
      <div class="table-scroll">${body}</div>
      <div class="table-foot">
        <span>共 ${list.length} 个有余量批次，按到期时间从近到远排列</span>
        <span>出库扣料遵循先到期先出</span>
      </div>
    </div>`;
  }

  function renderRecipes() {
    return `<div class="recipe-grid">${(state.menu || []).map(([name, price, img, recipe, desc]) => {
      const used = [];
      let maxCups = Infinity;
      let limiter = '';
      (recipe || []).forEach((amt, i) => {
        if (amt > 0) {
          const [mName, unit] = itemOf(i);
          const have = state.stock[i] || 0;
          const cap = Math.floor(have / amt);
          if (cap < maxCups) {
            maxCups = cap;
            limiter = mName;
          }
          used.push({ mName, unit, amt, have, low: have < amt });
        }
      });
      if (!Number.isFinite(maxCups)) maxCups = 0;

      return `<article class="recipe-card">
        <img src="images/${esc(img)}.png" alt="${esc(name)}" loading="lazy">
        <div class="recipe-body">
          <div class="between">
            <h2>${esc(name)}</h2>
            <b>¥${price}</b>
          </div>
          <p class="muted">${esc(desc || '标准冰饮配方')}</p>
          <div class="recipe-list">${used.map(u => `
            <div class="recipe-row">
              <span>${esc(u.mName)}</span>
              <span><b>${u.amt} ${esc(u.unit)}</b> <small class="muted">余 ${fmtNum(u.have)}</small></span>
            </div>`).join('')}
          </div>
          <div class="recipe-cap">
            <span class="muted">当前原料最多可做</span>
            <span class="${maxCups > 0 ? 'pos' : 'neg'}">${fmtNum(maxCups)} 杯${limiter ? `（受限于${esc(limiter)}）` : ''}</span>
          </div>
        </div>
      </article>`;
    }).join('')}</div>`;
  }

  function render() {
    if (!state) return;
    const tMap = transitMap();
    let content = '';
    if (tab === 'stock') content = renderStockTable(tMap);
    else if (tab === 'po') content = renderPoTable();
    else if (tab === 'log') content = renderLogTable();
    else if (tab === 'batch') content = renderBatchTable();
    else content = renderRecipes();

    const focusId = document.activeElement?.id;
    const selStart = document.activeElement?.selectionStart;

    view.innerHTML = `
      <div class="page-head">
        <div>
          <h1>库存与采购</h1>
          <p class="page-sub">${state.open ? '门店接单中' : '门店暂停接单'} · 与订单和出杯端实时共享同一数据库</p>
        </div>
        <div class="row">
          <button type="button" data-new-po>+ 新建订货</button>
          <button type="button" data-refresh>立即刷新</button>
        </div>
      </div>
      ${renderStats(tMap)}
      ${renderTabs()}
      ${renderFilterBar()}
      ${content}
    `;

    if (focusId === 'queryInput') {
      const inp = $('#queryInput');
      if (inp) {
        inp.focus();
        try { inp.setSelectionRange(selStart ?? inp.value.length, selStart ?? inp.value.length); } catch {}
      }
    }
  }

  function openMaterialDialog(kind, index) {
    resetActionKey();
    const was = state.stock[index];
    const [name, unit, , limit, suggest] = itemOf(index);
    const [z, loc, code, packCents] = detailOf(index);
    const meta = {
      buy: { title: `采购订货 · ${name}`, label: `订货数量（${unit}）`, min: 1, max: 1000000, def: suggest || 100, btn: '提交订货', note: '订货仅增加在途量，确认收货后才转入可用库存。' },
      waste: { title: `报损登记 · ${name}`, label: `报损数量（${unit}）`, min: 1, max: Math.max(1, was), def: 1, btn: '确认报损', note: '报损会立即从可用库存和临期批次中扣减。' },
      count: { title: `库存盘点 · ${name}`, label: `实盘数量（${unit}）`, min: 0, max: 1000000, def: was, btn: '提交盘点', note: '提交时核对盘点前余量，若期间有出入库变化将返回冲突提示。' },
    }[kind];

    modal.innerHTML = `<form id="matForm">
      <h2>${esc(meta.title)}</h2>
      <p class="dialog-meta">${esc(z)} · ${esc(loc)} · ${esc(code)}</p>
      <div class="dialog-info">
        <div class="between"><span>当前可用量</span><b>${fmtNum(was)} ${esc(unit)}</b></div>
        <div class="between"><span>预警线</span><span>${fmtNum(limit)} ${esc(unit)}</span></div>
        ${packCents > 0 ? `<div class="between"><span>参考单包估价</span><span>¥${fmtMoney(packCents)}</span></div>` : ''}
      </div>
      <label class="field">${esc(meta.label)}
        <input type="number" name="qty" min="${meta.min}" max="${meta.max}" step="1" value="${meta.def}" required>
        <span class="field-hint">${esc(meta.note)}</span>
      </label>
      <div id="deltaBox" class="delta-preview" hidden></div>
      <div id="dlgErr" class="dialog-error" hidden></div>
      <div class="dialog-actions">
        <button type="button" data-close>取消</button>
        <button type="submit" class="primary">${esc(meta.btn)}</button>
      </div>
    </form>`;

    const form = $('#matForm');
    const qtyInput = form.querySelector('[name="qty"]');
    const deltaBox = $('#deltaBox');
    const errBox = $('#dlgErr');

    const updateDelta = () => {
      if (kind !== 'count') return;
      const val = Number(qtyInput.value);
      if (!Number.isInteger(val) || val < 0) {
        deltaBox.hidden = true;
        return;
      }
      const d = val - was;
      deltaBox.hidden = false;
      deltaBox.innerHTML = d === 0
        ? '实盘与账面一致，无差额调整'
        : `预计调整：<b class="${d > 0 ? 'pos' : 'neg'}">${d > 0 ? '+' : ''}${fmtNum(d)} ${esc(unit)}</b>`;
    };
    updateDelta();
    qtyInput.addEventListener('input', () => { resetActionKey(); updateDelta(); });

    form.onsubmit = async e => {
      e.preventDefault();
      errBox.hidden = true;
      const qty = Number(qtyInput.value);
      if (!Number.isInteger(qty) || qty < meta.min || qty > 1000000) {
        errBox.textContent = meta.min === 0 ? '请输入非负整数' : '请输入大于 0 的整数';
        errBox.hidden = false;
        return;
      }
      if (kind === 'waste' && qty > was) {
        errBox.textContent = `报损数量不能超过当前可用量 ${fmtNum(was)} ${unit}`;
        errBox.hidden = false;
        return;
      }
      const payload = kind === 'count' ? { index, qty, was } : { index, qty };
      const submitBtn = form.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      await submitAction(kind, payload, {
        onError: (msg, status) => {
          errBox.textContent = status === 409 && kind === 'count'
            ? `${msg}。请关闭窗口后按最新库存重新盘点。`
            : msg;
          errBox.hidden = false;
        },
        onDone: () => modal.close(),
      });
      submitBtn.disabled = false;
    };

    modal.showModal();
  }

  function openNewPoDialog() {
    resetActionKey();
    const opts = state.items.map(([name, unit], i) => {
      const [z] = detailOf(i);
      const isLow = state.stock[i] <= state.items[i][3];
      return `<option value="${i}">${esc(name)}（${esc(z)}，余 ${fmtNum(state.stock[i])} ${esc(unit)}${isLow ? '，需补货' : ''}）</option>`;
    }).join('');

    const initSuggest = state.items[0]?.[4] || 1000;
    modal.innerHTML = `<form id="newPoForm">
      <h2>新建采购订货</h2>
      <p class="dialog-meta">提交后生成在途采购单，确认收货后才计入可用库存。</p>
      <label class="field">选择物料
        <select name="index">${opts}</select>
      </label>
      <label class="field">订货数量
        <input type="number" name="qty" min="1" max="1000000" step="1" value="${initSuggest}" required>
        <span class="field-hint" id="poUnitHint">单位：${esc(state.items[0]?.[1] || '')} · 建议订货 ${fmtNum(initSuggest)}</span>
      </label>
      <div id="dlgErr" class="dialog-error" hidden></div>
      <div class="dialog-actions">
        <button type="button" data-close>取消</button>
        <button type="submit" class="primary">提交订货</button>
      </div>
    </form>`;

    const form = $('#newPoForm');
    const sel = form.querySelector('[name="index"]');
    const qtyInput = form.querySelector('[name="qty"]');
    const hint = $('#poUnitHint');
    const errBox = $('#dlgErr');

    sel.addEventListener('change', () => {
      resetActionKey();
      const idx = Number(sel.value);
      const [, unit, , , suggest] = itemOf(idx);
      qtyInput.value = suggest || 100;
      hint.textContent = `单位：${unit} · 建议订货 ${fmtNum(suggest || 0)}`;
    });
    qtyInput.addEventListener('input', resetActionKey);

    form.onsubmit = async e => {
      e.preventDefault();
      errBox.hidden = true;
      const index = Number(sel.value);
      const qty = Number(qtyInput.value);
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000000) {
        errBox.textContent = '订货数量须为正整数';
        errBox.hidden = false;
        return;
      }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      await submitAction('buy', { index, qty }, {
        onError: msg => { errBox.textContent = msg; errBox.hidden = false; },
        onDone: () => { tab = 'po'; poFilter = 'open'; modal.close(); },
      });
      btn.disabled = false;
    };

    modal.showModal();
  }

  function openReceiveDialog(poNo) {
    const p = (state.po || []).find(x => x.no === poNo);
    if (!p) return;
    resetActionKey();
    const [name, unit] = itemOf(p.index);
    const [z, loc] = detailOf(p.index);
    modal.innerHTML = `<form id="rcForm">
      <h2>确认收货 · ${esc(poNo)}</h2>
      <p class="dialog-meta">确认后，该批物料立即转入可用库存并写入入库流水。</p>
      <div class="dialog-info">
        <div class="between"><span>物料</span><b>${esc(name)}</b></div>
        <div class="between"><span>目标货位</span><span>${esc(z)} · ${esc(loc)}</span></div>
        <div class="between"><span>入库数量</span><b>+${fmtNum(p.qty)} ${esc(unit)}</b></div>
        <div class="between"><span>当前可用</span><span>${fmtNum(state.stock[p.index])} ${esc(unit)}</span></div>
      </div>
      <div id="dlgErr" class="dialog-error" hidden></div>
      <div class="dialog-actions">
        <button type="button" data-close>取消</button>
        <button type="submit" class="primary">确认入库</button>
      </div>
    </form>`;

    const form = $('#rcForm');
    const errBox = $('#dlgErr');
    form.onsubmit = async e => {
      e.preventDefault();
      errBox.hidden = true;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      await submitAction('receipt', { id: poNo }, {
        onError: msg => { errBox.textContent = msg; errBox.hidden = false; },
        onDone: () => modal.close(),
      });
      btn.disabled = false;
    };
    modal.showModal();
  }

  document.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const d = btn.dataset;

    if ('close' in d) { modal.close(); resetActionKey(); return; }
    if ('refresh' in d) { sync(true); return; }
    if ('newPo' in d) { openNewPoDialog(); return; }
    if ('reset' in d) {
      zone = ''; query = '';
      if (tab === 'stock') stockFilter = 'all';
      if (tab === 'po') poFilter = 'all';
      if (tab === 'log') logType = 'all';
      if (tab === 'batch') batchDaysFilter = 'all';
      render();
      return;
    }
    if (d.stat) {
      zone = ''; query = '';
      if (d.stat === 'go-all') { tab = 'stock'; stockFilter = 'all'; }
      if (d.stat === 'go-low') { tab = 'stock'; stockFilter = 'low'; }
      if (d.stat === 'go-po') { tab = 'po'; poFilter = 'open'; }
      if (d.stat === 'go-near') { tab = 'batch'; batchDaysFilter = '3'; }
      render();
      return;
    }
    if (d.tab) { tab = d.tab; query = ''; zone = ''; render(); return; }
    if (d.stockFilter) { stockFilter = d.stockFilter; render(); return; }
    if (d.poFilter) { poFilter = d.poFilter; render(); return; }
    if (d.batchFilter) { batchDaysFilter = d.batchFilter; render(); return; }
    if (d.logmode) { logMode = d.logmode; render(); return; }
    if (d.jumpPo) { tab = 'po'; poFilter = 'open'; query = d.jumpPo; zone = ''; render(); return; }
    if ('buy' in d) { openMaterialDialog('buy', Number(d.buy)); return; }
    if ('waste' in d) { openMaterialDialog('waste', Number(d.waste)); return; }
    if ('count' in d) { openMaterialDialog('count', Number(d.count)); return; }
    if (d.receive) { openReceiveDialog(d.receive); }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'zoneSel') { zone = e.target.value; render(); }
    if (e.target.id === 'logType') { logType = e.target.value; render(); }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'queryInput') {
      query = e.target.value.trim();
      render();
    }
  });

  sync(true);
  setInterval(() => sync(false), 2000);
})();
