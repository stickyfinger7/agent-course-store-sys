'use strict';
const start = require('../shared/http.cjs');

const KEY_RE = /^[A-Za-z0-9]{12,64}$/;
const PO_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_MATERIALS = 72;
const MAX_QTY = 1000000;

function fail(msg) {
  const err = new Error(msg);
  err.statusCode = 400;
  throw err;
}

function assertKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    fail('请求标识无效');
  }
}

function assertIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_MATERIALS) {
    fail('物料索引无效');
  }
}

function assertQty(qty, min) {
  if (!Number.isInteger(qty) || qty < min || qty > MAX_QTY) {
    fail(min === 0 ? '盘点数量须为非负整数' : '数量须为正整数');
  }
}

function assertObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail('请求格式无效');
  }
}

async function handleC({ method, action, rev, body, read, write }) {
  if (method === 'GET' && action === 'state') {
    const state = await read();
    return String(state.rev) === rev ? { same: true } : state;
  }

  if (method !== 'POST') return null;

  assertObject(body);
  assertKey(body.key);

  let payload;
  if (action === 'buy' || action === 'waste') {
    assertIndex(body.index);
    assertQty(body.qty, 1);
    payload = { key: body.key, index: body.index, qty: body.qty };
  } else if (action === 'receipt') {
    if (typeof body.id !== 'string' || !PO_ID_RE.test(body.id)) {
      fail('采购单号无效');
    }
    payload = { key: body.key, id: body.id };
  } else if (action === 'count') {
    assertIndex(body.index);
    assertQty(body.qty, 0);
    if (!Number.isInteger(body.was) || body.was < 0 || body.was > 100000000) {
      fail('盘点前余量无效');
    }
    payload = { key: body.key, index: body.index, qty: body.qty, was: body.was };
  } else {
    return null;
  }

  const message = await write(action, payload);
  const state = await read();
  return { ...state, message };
}

module.exports = handleC;
if (require.main === module) start('C', __dirname, handleC).catch(e => {
  console.error('启动失败，请检查配置、网络、端口及数据库。', e.code || e.message);
  process.exitCode = 1;
});
