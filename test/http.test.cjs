'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const start = require('../shared/http.cjs');

async function serve(t, service, apply) {
  const pool = {
    async query(sql, args) {
      if (sql.includes('yjs.snapshot')) return { rows: [{ state: { stock: Array(72).fill(10), rev: 5 } }] };
      assert.match(sql, /yjs\.apply/);
      return { rows: [{ message: apply(args[0], JSON.parse(args[1])) }] };
    },
    async end() {},
  };
  const dir = path.join(__dirname, '..', service);
  const server = await start(service, dir, require(path.join(dir, 'server.cjs')), { pool, port: 0 });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.url;
}

test('公共入口只暴露当前随机路径下的页面、配方图和健康检查', async t => {
  const url = await serve(t, 'C');
  assert.equal((await fetch(new URL('/', url))).status, 404);
  assert.equal((await fetch(url + 'server.cjs')).status, 404);
  assert.equal((await fetch(url + 'api/health').then(r => r.json())).materials, 72);
  assert.match(await fetch(url).then(r => r.text()), /库存仓储/);
  for (const image of ['milk', 'fruit', 'coffee']) {
    const res = await fetch(url + 'images/' + image + '.png');
    assert.equal(res.headers.get('content-type'), 'image/png');
    await res.arrayBuffer();
  }
});

test('同源校验、规格合并、访客隔离和订单号', async t => {
  const client = 'customer000001';
  const sent = [];
  const url = await serve(t, 'A', (action, body) => {
    sent.push({ action, body });
    return 'A010 已下单，合计 ¥32';
  });
  const one = { product: 0, sugar: '少糖', ice: '正常冰', qty: 1 };
  const post = origin => fetch(url + 'api/orders?client=' + client, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'testorder0001', client, lines: [one, one] }),
  });
  assert.equal((await post('http://other.invalid')).status, 403);
  const res = await post(new URL(url).origin);
  assert.equal((await res.json()).no, 'A010');
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].body.client, client);
  assert.deepEqual(sent[0].body.lines, [{ ...one, qty: 2 }]);
});

test('查询相同版本、写入冲突和非法状态', async t => {
  const url = await serve(t, 'B', () => { throw Object.assign(Error('状态冲突'), { code: 'P0001' }); });
  const query = '?client=staff123456789';
  assert.deepEqual(await fetch(url + 'api/state' + query + '&rev=5').then(r => r.json()), { same: true });
  for (const [to, expected] of [[1, 409], [4, 403], [7, 400]]) {
    const res = await fetch(url + 'api/status' + query, {
      method: 'POST', headers: { origin: new URL(url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'teststatus0001', id: 'A001', to }),
    });
    assert.equal(res.status, expected);
  }
});
