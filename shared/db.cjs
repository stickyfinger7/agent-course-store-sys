'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');

function config(service) {
  const file = service + '.json';
  const home = os.homedir();
  const student = path.join(home, 'YJS-Key');
  const teacher = path.join(home, '.yjs-pg-lab', 'deliver');
  const dir = process.env.YJS_KEYS || (fs.existsSync(path.join(student, file)) ? student : teacher);
  const location = path.join(dir, file);
  let c;
  try {
    c = JSON.parse(fs.readFileSync(location, 'utf8'));
  } catch {
    throw Error('无法读取 ' + file + '，请检查 YJS_KEYS 或 ~/YJS-Key 下的角色配置');
  }
  if (c?.user !== 'yjs_' + service.toLowerCase() || !c.host || c.port !== 55432 || !c.ca || !c.password) {
    throw Error(file + ' 的角色、地址或 TLS 配置不完整');
  }
  return {
    host: c.host, port: c.port, database: 'yjs', user: c.user, password: c.password,
    ssl: { ca: c.ca, rejectUnauthorized: true },
    max: 4, connectionTimeoutMillis: 4500, statement_timeout: 6000,
  };
}

function connect(service) {
  const pool = new Pool(config(service));
  pool.on('error', err => console.error(service, '空闲连接中断', err.code));
  return pool;
}

async function snapshot(pool, client) {
  const { rows } = await pool.query('SELECT yjs.snapshot($1) AS state', [client]);
  return rows[0].state;
}

async function health(pool, service) {
  const state = await snapshot(pool, 'connectioncheck00');
  if (state?.stock?.length !== 72) throw Error('请检查课堂库的物料数据');
  return { ok: true, role: service, materials: state.stock.length, rev: state.rev };
}

async function apply(pool, client, action, body) {
  // The database owns stock, order transitions, transactions and idempotency.
  const { rows } = await pool.query('SELECT yjs.apply($1,$2::jsonb) AS message',
    [action, JSON.stringify({ ...body, client })]);
  return rows[0].message;
}

module.exports = { connect, snapshot, health, apply };
