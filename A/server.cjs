'use strict';

const start = require('../shared/http.cjs');
const { fail } = require('../shared/errors.cjs');

function normalize(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 30) fail(400, '订单需包含 1 至 30 行');
  const merged = new Map();
  for (const line of lines) {
    const { product, sugar, ice, qty } = line || {};
    if (![0, 1, 2].includes(product) || !['标准糖', '少糖', '无糖'].includes(sugar) ||
        !['正常冰', '少冰', '去冰'].includes(ice) || !Number.isInteger(qty) || qty < 1) {
      fail(400, '商品、规格或数量无效');
    }
    const spec = [product, sugar, ice].join('/');
    const total = (merged.get(spec)?.qty || 0) + qty;
    if (total > 50) fail(400, '同一规格最多 50 杯');
    merged.set(spec, { product, sugar, ice, qty: total });
  }
  return [...merged.values()];
}

async function handler({ method, action, body, read, write }) {
  if (method === 'GET' && action === 'state') return read();
  if (method !== 'POST' || !['orders', 'status'].includes(action)) return;
  const { key, id, to } = body;
  let payload;
  if (action === 'orders') {
    payload = { key, lines: normalize(body.lines) };
  } else {
    if (typeof id !== 'string' || !id.trim() || id.length > 64) fail(400, '订单号无效');
    if (to !== 4) fail(403, '顾客只能取消订单');
    payload = { key, id, to };
  }
  const message = await write(action, payload);
  // yjs.apply returns the original receipt on retries, even after newer orders arrive.
  const no = action === 'orders' ? message.split(' ')[0] : id;
  return { ...await read(), message, no };
}

module.exports = handler;
if (require.main === module) start('A', __dirname, handler).catch(err => {
  console.error('启动失败', err.code || err.message);
  process.exitCode = 1;
});
