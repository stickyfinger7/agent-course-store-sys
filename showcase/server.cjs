'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { exec } = require('node:child_process');
const rules = require('./rules.cjs');

const PORT = Number(process.env.PORT || 8188);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

let state = rules.init();
let lastEvent = {
  id: 0,
  ts: Date.now(),
  stage: 'INIT',
  actor: 'SYSTEM',
  title: '系统就绪 · 三端共享同一内存事务库',
  detail: '鲜牛奶 168,000 mL · 72 种物料 · 168 个在库批次',
  orderNo: null,
  deltas: [],
};

const sseClients = new Set();

function buildSnapshot() {
  const completedOrders = state.orders.filter(o => o.status === 3);
  const completedAmount = completedOrders.reduce((acc, o) => acc + o.sum, 0);
  const completedCups = completedOrders.reduce((acc, o) => acc + o.cups, 0);
  const cancelledCount = state.orders.filter(o => o.status === 4).length;

  return {
    rev: state.rev,
    open: state.open,
    stock: [...state.stock],
    items: rules.items.map((x, i) => [x[0], x[1], state.stock[i], x[3], x[4]]),
    menu: rules.menu,
    orders: state.orders.map(o => ({
      no: o.no,
      lines: o.lines.map(l => ({ ...l })),
      sum: o.sum,
      cups: o.cups,
      time: o.time,
      status: o.status,
      usage: o.usage,
    })),
    po: state.po.map(p => ({ ...p })),
    log: state.log.slice(0, 300).map(l => ({ ...l })),
    details: state.details,
    batches: state.batches.filter(b => b.qty > 0).map(b => ({ ...b })),
    metrics: {
      totalOrders: state.orders.length,
      pendingCount: state.orders.filter(o => o.status === 0).length,
      makingCount: state.orders.filter(o => o.status === 1).length,
      readyCount: state.orders.filter(o => o.status === 2).length,
      completedCount: completedOrders.length,
      cancelledCount,
      completedAmount,
      completedCups,
    },
    lastEvent,
  };
}

function broadcastState() {
  if (!sseClients.size) return;
  const payload = `event: state\ndata: ${JSON.stringify(buildSnapshot())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const VENDOR_MAP = {
  '/vendor/Sortable.min.js': fs.existsSync(path.join(PUBLIC_DIR, 'vendor', 'Sortable.min.js'))
    ? path.join(PUBLIC_DIR, 'vendor', 'Sortable.min.js')
    : path.join(__dirname, 'node_modules', 'sortablejs', 'Sortable.min.js'),
  '/vendor/lucide.min.js': fs.existsSync(path.join(PUBLIC_DIR, 'vendor', 'lucide.min.js'))
    ? path.join(PUBLIC_DIR, 'vendor', 'lucide.min.js')
    : path.join(__dirname, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js'),
};

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      sendJson(res, 404, { error: '静态资源不存在' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.png' ? 'public, max-age=3600' : 'no-store',
    });
    res.end(buf);
  });
}

async function readJsonBody(req) {
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) {
      const err = new Error('请求体过大');
      err.statusCode = 413;
      throw err;
    }
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON 格式无效');
    }
    return parsed;
  } catch {
    const err = new Error('JSON 格式无效');
    err.statusCode = 400;
    throw err;
  }
}

function computeDeltas(beforeStock, afterStock) {
  const deltas = [];
  for (let i = 0; i < afterStock.length; i++) {
    const diff = afterStock[i] - beforeStock[i];
    if (diff !== 0) {
      deltas.push({
        index: i,
        name: rules.items[i][0],
        unit: rules.items[i][1],
        diff,
        after: afterStock[i],
      });
    }
  }
  return deltas;
}

function describeEvent(action, body, message, deltas) {
  const id = (lastEvent.id || 0) + 1;
  const ts = Date.now();
  if (action === 'orders') {
    const no = message.split(' ')[0];
    const order = state.orders.find(o => o.no === no);
    return {
      id,
      ts,
      stage: 'A_ORDER',
      actor: 'A 顾客端',
      title: `${no} 下单成功（¥${order ? order.sum : ''} · ${order ? order.cups : ''} 杯）`,
      detail: deltas.map(d => `${d.name} ${d.diff > 0 ? '+' : ''}${d.diff} ${d.unit}`).join('、') || message,
      orderNo: no,
      deltas,
    };
  }
  if (action === 'status') {
    const to = Number(body.to);
    const no = body.id;
    if (to === 4) {
      return {
        id,
        ts,
        stage: 'A_CANCEL',
        actor: 'A 顾客端',
        title: `${no} 接单前取消 · 原料已原路退库`,
        detail: deltas.map(d => `${d.name} +${d.diff} ${d.unit}`).join('、') || message,
        orderNo: no,
        deltas,
      };
    }
    const order = state.orders.find(o => o.no === no);
    const stageLabels = {
      1: `${no} 店员已接单 · 进入制作中`,
      2: `${no} 制作完成 · 呼叫顾客取餐`,
      3: `${no} 顾客已取走 · 营收入账 +¥${order ? order.sum : 0}`,
    };
    return {
      id,
      ts,
      stage: to === 3 ? 'B_COMPLETE' : 'B_STATUS',
      actor: 'B 店员端',
      title: stageLabels[to] || message,
      detail: to === 3 ? '出杯与取走阶段不再重复扣料，订单计入现场实收' : '订单状态已实时同步至顾客手机端',
      orderNo: no,
      deltas: [],
    };
  }
  if (action === 'open') {
    return {
      id,
      ts,
      stage: 'B_OPEN',
      actor: 'B 店员端',
      title: state.open ? '门店恢复接单' : '门店暂停接单（已接旧单继续处理）',
      detail: message,
      orderNo: null,
      deltas: [],
    };
  }
  if (['buy', 'receipt', 'waste', 'count'].includes(action)) {
    const actionMap = {
      buy: '新建采购在途单',
      receipt: '采购确认收货入库',
      waste: '登记原料报损',
      count: '完成库存盘点调整',
    };
    return {
      id,
      ts,
      stage: 'C_STOCK',
      actor: 'C 仓储端',
      title: `${actionMap[action]} · ${message}`,
      detail: deltas.length
        ? deltas.map(d => `${d.name} ${d.diff > 0 ? '+' : ''}${d.diff} ${d.unit}`).join('、')
        : '在途采购单已记录，待确认收货后计入可用库存',
      orderNo: body.id || null,
      deltas,
    };
  }
  return {
    id,
    ts,
    stage: 'OTHER',
    actor: 'SYSTEM',
    title: message,
    detail: '',
    orderNo: null,
    deltas,
  };
}

const VALID_ACTIONS = new Set(['orders', 'status', 'open', 'buy', 'receipt', 'waste', 'count']);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = decodeURIComponent(url.pathname);

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        mode: 'single-pc-showcase',
        materials: state.stock.length,
        rev: state.rev,
      });
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: state\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const rev = url.searchParams.get('rev');
      if (rev !== null && String(state.rev) === rev) {
        return sendJson(res, 200, { same: true });
      }
      return sendJson(res, 200, buildSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/reset') {
      state = rules.init();
      lastEvent = {
        id: (lastEvent.id || 0) + 1,
        ts: Date.now(),
        stage: 'RESET',
        actor: '演示控制台',
        title: '已恢复开课初始数据',
        detail: '鲜牛奶 168,000 mL · 咖啡豆 15,360 g · 杯盖套装 3,560 套',
        orderNo: null,
        deltas: [],
      };
      broadcastState();
      return sendJson(res, 200, { ...buildSnapshot(), message: '已恢复初始状态' });
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      const action = pathname.slice(5);
      if (!VALID_ACTIONS.has(action)) {
        return sendJson(res, 404, { error: '未知业务动作' });
      }
      const body = await readJsonBody(req);
      const client = url.searchParams.get('client') || body.client || 'showcaseclient0001';
      const key = body.key || `auto${Date.now()}${Math.random().toString(16).slice(2, 10)}`;
      const beforeRev = state.rev;
      const beforeStock = [...state.stock];

      let message;
      try {
        message = rules.run(state, action, { ...body, key, client });
      } catch (bizErr) {
        return sendJson(res, 409, { error: bizErr.message || '业务校验未通过' });
      }

      // Only record new event if this wasn't an idempotent replay
      if (state.rev !== beforeRev) {
        const deltas = computeDeltas(beforeStock, state.stock);
        lastEvent = describeEvent(action, body, message, deltas);
        broadcastState();
      }

      const no = action === 'orders' ? message.split(' ')[0] : (body.id || null);
      return sendJson(res, 200, {
        ...buildSnapshot(),
        message,
        no,
      });
    }

    // Vendor assets
    if (req.method === 'GET' && Object.hasOwn(VENDOR_MAP, pathname)) {
      return sendFile(res, VENDOR_MAP[pathname]);
    }

    // Public static files
    if (req.method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safePath = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!safePath.startsWith(PUBLIC_DIR)) {
        return sendJson(res, 403, { error: '禁止越界访问' });
      }
      return sendFile(res, safePath);
    }

    sendJson(res, 405, { error: '不支持的请求方法' });
  } catch (err) {
    sendJson(res, err.statusCode || 500, { error: err.message || '服务内部异常' });
  }
});

server.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    const url = `http://127.0.0.1:${PORT}/`;
    console.log(`\n[提示] 端口 ${PORT} 已有门店服务在运行，可直接访问: ${url}\n`);
    if (process.argv.includes('--open')) {
      exec(`start "" "${url}"`);
    }
    process.exit(0);
  }
  console.error('服务启动异常:', err.message || err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`\n==================================================`);
  console.log(`  有间山 · 三端实时联动门店系统（单机与容器部署工作台）`);
  console.log(`  监听地址: http://${HOST}:${PORT}/`);
  console.log(`  本机访问: ${url}`);
  console.log(`==================================================\n`);
  if (process.argv.includes('--open')) {
    exec(`start "" "${url}"`);
  }
});
