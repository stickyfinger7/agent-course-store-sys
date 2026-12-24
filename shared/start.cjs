'use strict';

const path = require('node:path');
const start = require('./http.cjs');

async function main() {
  const servers = [];
  try {
    for (const service of ['A', 'B', 'C']) {
      const dir = path.join(__dirname, '..', service);
      const handler = require(path.join(dir, 'server.cjs'));
      servers.push(await start(service, dir, handler));
    }
  } catch (err) {
    for (const server of servers) server.close();
    throw err;
  }
}

main().catch(err => {
  console.error('启动失败', err.message);
  process.exitCode = 1;
});
