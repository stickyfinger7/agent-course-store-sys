'use strict';

const { connect, health } = require('./db.cjs');

async function check(service) {
  const pool = connect(service);
  try {
    const state = await health(pool, service);
    console.log(service, 'TLS 读取成功，物料', state.materials, '版本', state.rev);
  } finally {
    await pool.end();
  }
}

const services = process.argv.slice(2);
for (const service of services.length ? services : ['A', 'B', 'C']) {
  if (!['A', 'B', 'C'].includes(service)) throw Error('仅支持 A、B、C');
  check(service).catch(err => {
    console.error(service, '连接检查失败', err.code || err.message);
    process.exitCode = 1;
  });
}
