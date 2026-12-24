'use strict';

const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const db = require('./db.cjs');
const { fail } = require('./errors.cjs');

const roles = { A: 'shop', B: 'bar', C: 'warehouse' };
const ports = { A: 8101, B: 8102, C: 8103 };
const actions = { A: ['orders', 'status'], B: ['status', 'open'], C: ['buy', 'receipt', 'waste', 'count'] };
const token = /^[a-zA-Z0-9]{12,64}$/;
const files = new Map([
  ['index.html', 'text/html'], ['app.js', 'text/javascript'], ['rules.js', 'text/javascript'],
  ['catalog.js', 'text/javascript'], ['style.css', 'text/css'],
]);

function send(res, status, value, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type === 'image/png' ? type : type + '; charset=utf-8',
    'Cache-Control': type === 'image/png' ? 'private, max-age=900' : 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  });
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

async function parseBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(400, '请发送 JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) fail(413, '请求体过大');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'JSON 格式无效');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, '需要 JSON 对象');
  if (typeof body.key !== 'string' || !token.test(body.key)) fail(400, '请求标识无效');
  return body;
}

function session(req, res, service) {
  const name = 'store_' + service;
  const entry = (req.headers.cookie || '').split(/;\s*/).find(v => v.startsWith(name + '='));
  const existing = entry?.slice(name.length + 1);
  if (existing && /^[a-f0-9]{48}$/.test(existing)) return existing;
  const id = randomBytes(24).toString('hex');
  res.setHeader('Set-Cookie', name + '=' + id + '; HttpOnly; SameSite=Strict; Path=/');
  return id;
}

async function route(req, res, { service, dir, handler, pool, base }) {
  const { method, headers } = req;
  const port = req.socket.localPort;
  if (process.env.YJS_HOST !== '0.0.0.0' && (!['127.0.0.1:' + port, 'localhost:' + port].includes(headers.host) ||
      (method === 'POST' && headers.origin !== 'http://' + headers.host))) fail(403, '请从本端页面访问');
  const { pathname, searchParams } = new URL(req.url, 'http://' + headers.host);
  if (!pathname.startsWith(base)) fail(404, '请使用启动窗口中的完整网址');
  const name = pathname.slice(base.length);
  const sid = session(req, res, service);
  if (!name.startsWith('api/')) {
    if (method !== 'GET') fail(405, '仅支持 GET');
    if (service === 'A' && !name) return send(res, 200, { service, message: '顾客点单 API 已启动' });
    if (/^images\/(milk|coffee|fruit)\.png$/.test(name)) {
      return send(res, 200, await readFile(path.join(__dirname, name)), 'image/png');
    }
    if (/^images\/[0-2]\.png$/.test(name)) {
      return send(res, 200, await readFile(path.join(dir, 'public', name)), 'image/png');
    }
    const file = name || 'index.html';
    if (!files.has(file)) fail(404, '文件不存在');
    return send(res, 200, await readFile(path.join(dir, 'public', file)), files.get(file));
  }

  const action = name.slice(4);
  if (method === 'GET' && action === 'health') return send(res, 200, await db.health(pool, service));
  if (method !== 'GET' && method !== 'POST') fail(405, '不支持此方法');
  if (method === 'GET' ? action !== 'state' : !actions[service].includes(action)) fail(404, '接口不存在');
  const role = searchParams.get('role');
  const client = searchParams.get('client');
  if (!client || !token.test(client)) fail(400, '会话标识无效');
  if (role !== null && role !== roles[service]) fail(403, '角色不匹配');
  const body = method === 'POST' ? await parseBody(req) : null;
  if (body && 'client' in body && body.client !== client) fail(403, '会话不匹配');

  // Bind the customer identity to a server-issued cookie in addition to the tab's client.
  const visitor = service === 'A' ? createHash('sha256').update(sid + '/' + client).digest('hex') : client;
  const rev = method === 'GET' ? searchParams.get('rev') : null;
  const result = await handler({
    method, action, body, client, rev,
    read: () => db.snapshot(pool, visitor),
    write: (op, payload) => db.apply(pool, visitor, op, payload),
  });
  if (!result) fail(404, '接口不存在');
  send(res, 200, rev !== null && String(result.rev) === rev ? { same: true } : result);
}

function respondError(res, err) {
  if (err.code === 'P0001') {
    const status = err.message === '找不到订单' ? 404 : err.message === '无权执行此操作' ? 403 : 409;
    return send(res, status, { error: err.message });
  }
  if (err.code === 'ENOENT') return send(res, 404, { error: '文件不存在' });
  if (err.statusCode) return send(res, err.statusCode, { error: err.message });
  console.error('请求失败', err.code || err.name);
  send(res, 500, { error: '服务异常，请核对数据库连接' });
}

async function start(service, dir, handler, options = {}) {
  const port = Number(options.port ?? process.env['PORT_' + service] ?? ports[service]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('端口配置无效');
  const pool = options.pool ?? db.connect(service);
  const base = '/' + randomBytes(12).toString('hex') + '/';
  const context = { service, dir, handler, pool, base };
  const server = http.createServer((req, res) => {
    route(req, res, context).catch(err => respondError(res, err));
  });
  try {
    await db.health(pool, service);
    server.listen(port, process.env.YJS_HOST || '127.0.0.1');
    await once(server, 'listening');
  } catch (err) {
    await pool.end();
    throw err;
  }
  server.once('close', () => pool.end());
  server.url = 'http://127.0.0.1:' + server.address().port + base;
  console.log(service + ' ' + server.url);
  return server;
}

module.exports = start;


