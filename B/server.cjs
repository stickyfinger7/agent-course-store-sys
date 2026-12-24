'use strict';

const start = require('../shared/http.cjs');
const { fail } = require('../shared/errors.cjs');

async function handler({ method, action, body, read, write }) {
  if (method === 'GET' && action === 'state') return read();
  if (method !== 'POST' || !['status', 'open'].includes(action)) return;
  const { key, id, to, value } = body;
  if (action === 'open') {
    if (typeof value !== 'boolean') fail(400, '接单开关必须是布尔值');
    const message = await write(action, { key, value });
    return { ...await read(), message };
  }
  if (to === 4) fail(403, '请由顾客取消订单');
  if (typeof id !== 'string' || !id.trim() || id.length > 64 || ![1, 2, 3].includes(to)) {
    fail(400, '订单号或目标状态无效');
  }
  // yjs.apply checks retries before validating the transition under the store lock.
  const message = await write(action, { key, id, to });
  return { ...await read(), message, no: id };
}

module.exports = handler;
if (require.main === module) start('B', __dirname, handler).catch(err => {
  console.error('启动失败', err.code || err.message);
  process.exitCode = 1;
});
