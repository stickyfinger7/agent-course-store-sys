'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createTestPoolFactory } = require('./postgres.cjs');
const integration = process.env.YJS_LAB_DIR ? test : test.skip;
const path = require('node:path');
const { once } = require('node:events');
const start = require('../shared/http.cjs');

const key = () => randomUUID().replaceAll('-', '');
const milk = { product: 0, sugar: '少糖', ice: '正常冰', qty: 1 };

async function fixture(t) {
  const poolFor = await createTestPoolFactory(t);
  const servers = new Map();
  const urls = {};
  async function stop(service) {
    const server = servers.get(service);
    server.close();
    await once(server, 'close');
    servers.delete(service);
  }
  async function launch(service) {
    if (servers.has(service)) await stop(service);
    const dir = path.join(__dirname, '..', service);
    const handler = require(path.join(dir, 'server.cjs'));
    const server = await start(service, dir, handler, { pool: poolFor(service), port: 0 });
    servers.set(service, server);
    urls[service] = server.url.slice(0, -1);
  }
  t.after(async () => {
    for (const s of servers.keys()) await stop(s);
  });
  for (const service of ['A', 'B', 'C']) await launch(service);

  function client(service, id = key()) {
    const role = { A: 'shop', B: 'bar' }[service];
    let cookie = '';
    return async function request(action = 'state', data, status = 200, extra = {}) {
      const query = new URLSearchParams({ client: id, ...(role && { role }), ...extra });
      const headers = { cookie, origin: new URL(urls[service]).origin, 'Content-Type': 'application/json' };
      const body = data && { key: key(), ...(role && { client: id }), ...data };
      const res = await fetch(urls[service] + '/api/' + action + '?' + query, {
        headers, method: data ? 'POST' : 'GET', body: data ? JSON.stringify(body) : undefined,
      });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      const json = await res.json();
      assert.equal(res.status, status, action + ' ' + (json.error || ''));
      if (status !== 200) assert.ok(json.error);
      return json;
    };
  }
  return { a: client('A'), b: client('B'), c: client('C'), client, urls, launch };
}

integration('页面资源、初始数据、增量查询、角色和请求校验', async t => {
  const { urls, a, b, c } = await fixture(t);
  for (const base of [urls.B, urls.C]) {
    for (const file of ['/', '/app.js', '/catalog.js', '/style.css']) {
      const res = await fetch(base + file);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).length > 0);
    }
    assert.equal((await fetch(base + '/server.cjs')).status, 404);
  }
  const first = await c();
  assert.equal(first.items.length, 72);
  assert.equal(first.details.length, 72);
  assert.equal(first.po.filter(p => !p.done).length, 8);
  assert.equal(first.batches.length, 168);
  assert.deepEqual(await c('state', null, 200, { rev: first.rev }), { same: true });
  await a('state', null, 403, { role: 'bar' });
  await b('open', { client: 'someoneElse123', value: false }, 403);
  await b('open', { value: 1 }, 400);
  await c('waste', { index: 72, qty: 1 }, 400);
  await a('orders', { lines: [milk, { ...milk, qty: 50 }] }, 400);
  await a('orders', { lines: [{ ...milk, product: 3 }] }, 400);
  await a('open', { value: false }, 404);
  assert.equal((await c()).rev, first.rev);
});

integration('顾客下单、店员接单叫号、仓储扣料、同 key 重放和冲突', async t => {
  const { a, b, c } = await fixture(t);
  const before = await c();
  const order = { key: key(), lines: [milk, { ...milk, sugar: '无糖' }] };
  const placed = await a('orders', order);
  assert.equal(placed.no, 'A001');
  assert.equal(placed.orders[0].sum, 32);
  assert.equal(placed.orders[0].lines.length, 2);
  assert.deepEqual((await b()).orders, placed.orders);
  assert.equal((await a('orders', order)).rev, placed.rev);
  await a('orders', { ...order, lines: [milk] }, 409);
  const after = await c();
  assert.equal(after.log.length, 4);
  assert.equal(after.stock[0], before.stock[0] - 400);
  for (const entry of after.log) {
    assert.equal(entry.no, placed.no);
    assert.equal(entry.left, before.stock[entry.i] + entry.n);
  }
  const accept = { key: key(), id: placed.no, to: 1 };
  await b('status', { id: placed.no, to: 4 }, 403);
  await b('status', { id: placed.no, to: 2 }, 409);
  const accepted = await b('status', accept);
  assert.equal(accepted.no, placed.no);
  assert.equal((await b('status', accept)).rev, accepted.rev);
  await a('status', { id: placed.no, to: 4 }, 409);
  await b('open', { value: false });
  await a('orders', { lines: [milk] }, 409);
  assert.equal((await a('orders', order)).no, placed.no);
  for (const to of [2, 3]) await b('status', { id: placed.no, to });
  assert.equal((await a()).orders[0].status, 3);
  assert.deepEqual((await c()).stock, after.stock);
  await b('open', { value: true });
  assert.equal((await a()).open, true);
});

integration('同 client 不同会话隔离，跨批扣料和原批次退料', async t => {
  const { client, c } = await fixture(t);
  const id = key();
  const a = client('A', id);
  const other = client('A', id);
  const first = await c();
  await c('count', { index: 0, was: first.stock[0], qty: 100 });
  const purchase = await c('buy', { index: 0, qty: 1000 });
  const before = await c('receipt', { id: purchase.po[0].no });
  const order = await a('orders', { lines: [milk, milk] });
  assert.equal(order.orders[0].lines.length, 1);
  assert.equal(order.orders[0].cups, 2);
  assert.equal((await c()).log.filter(e => e.no === order.no && e.i === 0).length, 2);
  const cancel = { key: key(), id: order.no, to: 4 };
  assert.deepEqual((await other()).orders, []);
  await other('status', cancel, 404);
  const cancelled = await a('status', cancel);
  assert.equal((await a('status', cancel)).rev, cancelled.rev);
  assert.deepEqual((await c()).batches, before.batches);
  assert.deepEqual((await c()).stock, before.stock);
});

integration('订货、收货防重、报损、盘点冲突和数据库重开', async t => {
  const { c, launch } = await fixture(t);
  const initial = await c();
  const buy = await c('buy', { index: 0, qty: 200 });
  assert.equal(buy.stock[0], initial.stock[0]);
  const receipt = { key: key(), id: buy.po.find(p => !initial.po.some(old => old.no === p.no)).no };
  const received = await c('receipt', receipt);
  assert.equal(received.stock[0], initial.stock[0] + 200);
  assert.equal((await c('receipt', receipt)).rev, received.rev);
  await c('receipt', { id: receipt.id }, 409);
  const waste = await c('waste', { index: 0, qty: 50 });
  assert.equal(waste.stock[0], initial.stock[0] + 150);
  await c('count', { index: 0, was: received.stock[0], qty: 1 }, 409);
  const count = await c('count', { index: 0, was: waste.stock[0], qty: waste.stock[0] + 10 });
  assert.equal(count.stock[0], waste.stock[0] + 10);
  for (const service of ['A', 'B', 'C']) await launch(service);
  const reopened = await c();
  assert.deepEqual(reopened.stock, count.stock);
  assert.deepEqual(reopened.log, count.log);
  assert.equal((await c('receipt', receipt)).rev, count.rev);
});

integration('原料不足时回滚整单，抢最后一杯和接单取消竞争各只有一次成功', async t => {
  const { a, b, c, client } = await fixture(t);
  const other = client('A');
  await Promise.all([a(), other(), b()]);
  const initial = await c();
  await c('count', { index: 7, was: initial.stock[7], qty: 0 });
  const empty = await c();
  await a('orders', { lines: [milk] }, 409);
  assert.deepEqual(await c(), empty);
  assert.deepEqual((await b()).orders, []);
  await c('count', { index: 7, was: 0, qty: 1 });
  const race = await Promise.allSettled([a('orders', { lines: [milk] }), other('orders', { lines: [milk] })]);
  const winner = race.findIndex(r => r.status === 'fulfilled');
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(race[1 - winner].reason.actual, 409);
  const id = race[winner].value.no;
  assert.equal(id, 'A001');
  const results = await Promise.allSettled([
    b('status', { id, to: 1 }), [a, other][winner]('status', { id, to: 4 }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.actual, 409);
  assert.equal((await c()).stock[7], results[0].status === 'fulfilled' ? 0 : 1);
});
