'use strict';

const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');

// Only use a private, temporary Unix socket. Never use a developer's configured database.
function temporaryPostgres() {
  const root = mkdtempSync('/tmp/store-pg-');
  const data = path.join(root, 'pgdata');
  const run = (command, ...args) => execFileSync(command, args, {
    env: { PATH: process.env.PATH, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    run('initdb', '-D', data, '-U', 'store_test', '-A', 'trust', '-E', 'UTF8', '--no-sync');
    run('pg_ctl', '-D', data, '-l', path.join(root, 'server.log'), '-o',
      "-c listen_addresses='' -k " + root, '-w', 'start');
  } catch (err) {
    rmSync(root, { recursive: true, force: true });
    throw err;
  }
  return {
    config: { host: root, port: 5432, database: 'postgres', user: 'store_test' },
    close() {
      run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
      rmSync(root, { recursive: true, force: true });
    },
  };
}


// Use the instructor's schema only inside the isolated cluster. No real credentials needed.
async function createTestPoolFactory(t) {
  const { readFileSync } = require('node:fs');
  const { Client, Pool } = require('pg');
  const file = name => readFileSync(path.join(process.env.YJS_LAB_DIR, name), 'utf8');
  const sample = JSON.parse(file('资料/样例.json'));
  const pg = temporaryPostgres();
  t.after(() => pg.close());
  const admin = new Client(pg.config);
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE yjs');
    for (const name of ['yjs_a', 'yjs_b', 'yjs_c', 'yjs_d']) {
      await admin.query('CREATE ROLE ' + name + ' LOGIN');
    }
  } finally {
    await admin.end();
  }
  const config = { ...pg.config, database: 'yjs' };
  const db = new Client(config);
  await db.connect();
  try {
    await db.query(file('结构.sql'));
    await db.query('INSERT INTO yjs.sample VALUES ($1)', [{ recipes: sample.recipes }]);
    for (const [i, item] of sample.items.entries()) {
      await db.query('INSERT INTO yjs.material VALUES ($1,$2,$3,$4,$5,$6)',
        [i, item[0], item[1], item[3], item[4], JSON.stringify(sample.details[i])]);
    }
    for (const b of sample.batches) {
      await db.query('INSERT INTO yjs.lot VALUES ($1,$2,$3,$4,$5)', [b.batch, b.i, b.qty, b.date, b.expiry]);
    }
    for (const p of sample.po) {
      await db.query('INSERT INTO yjs.purchase VALUES ($1,$2,$3,$4,$5)', [p.no, p.index, p.qty, p.time, p.done]);
    }
    await db.query(file('业务.sql'));
  } finally {
    await db.end();
  }
  return service => new Pool({ ...config, user: 'yjs_' + service.toLowerCase() });
}

module.exports = { createTestPoolFactory };
