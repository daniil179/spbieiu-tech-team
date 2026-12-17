import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import { createApp } from '../server/index.mjs';

test('Приватные файлы исключены из dev и готовой сборки', async (t) => {
  const parent = resolve('.data');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'static-test-'));
  const marker = randomUUID();
  let dev;
  let http;
  let db;
  t.after(async () => {
    await dev?.close();
    if (http) await new Promise((ok) => http.close(ok));
    db?.close();
    if (!relative(parent, dir).startsWith('static-test-')) throw new Error('Неверная проверочная папка.');
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'private.txt'), marker);
  const route = `/.data/${basename(dir)}/private.txt`;
  dev = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 0, ws: false } });
  await dev.listen();
  const devUrl = `http://127.0.0.1:${dev.httpServer.address().port}`;
  const frontend = await fetch(devUrl + '/src/main.tsx');
  assert.equal(frontend.status, 200);
  for (const path of [route, `/@fs/${resolve(dir, 'private.txt').replaceAll('\\', '/')}`,
    '/server/security.mjs', '/config.json']) {
    const response = await fetch(devUrl + path);
    if (path === '/config.json') assert.equal((await response.json()).apiBaseUrl, '/api');
    else {
      assert.ok([403, 404].includes(response.status), `Недопустимый статус ${response.status} для закрытого пути`);
      assert.equal((await response.text()).includes(marker), false);
    }
  }
  const instance = createApp({ dataDir: dir });
  db = instance.db;
  http = await new Promise((ok, fail) => {
    const server = instance.app.listen(0, '127.0.0.1', () => ok(server));
    server.once('error', fail);
  });
  const url = `http://127.0.0.1:${http.address().port}`;
  assert.equal((await fetch(url + route)).status, 404);
  assert.equal((await fetch(url + '/.data/' + basename(dir) + '/admin-account.txt')).status, 404);
  assert.equal((await fetch(url + '/api/health')).status, 200);
  assert.equal((await fetch(url + '/api/session')).status, 401);
  assert.throws(() => createApp({ dataDir: resolve('public', 'private') }), /DATA_DIR/);
});
