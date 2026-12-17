import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Нужен Node.js 24 LTS');
function port(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error(`Некорректный порт ${name}`);
  return value;
}
const webPort = port('PORT', 3000), corePort = port('CORE_PORT', 8000), ideasPort = port('IDEAS_PORT', 8093);
if (new Set([webPort, corePort, ideasPort]).size !== 3) throw new Error('Трём серверам нужны разные порты');
const py = process.env.UNIFIED_PYTHON || join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(py)) throw new Error('Создай .venv и установи Python-зависимости из requirements-unified.txt');
const ideasDsn = process.env.IDEAS_DATABASE_URL;
if (!ideasDsn) throw new Error('Задай IDEAS_DATABASE_URL для отдельной PostgreSQL-БД идей и команд');
if (!existsSync(join(root, 'dist/index.html'))) throw new Error('Сначала выполни npm run build');
if (process.env.CORE_DATABASE_URL) {
  const a = new URL(ideasDsn), b = new URL(process.env.CORE_DATABASE_URL.replace('postgresql+psycopg:', 'postgresql:'));
  if (a.hostname === b.hostname && (a.port || '5432') === (b.port || '5432') && a.pathname === b.pathname) {
    throw new Error('Модулям идей и ТЗ нужны разные базы PostgreSQL');
  }
}
if (process.env.ENABLE_TELEGRAM === '1' && !process.env.TELEGRAM_TOKEN) {
  throw new Error('Для ENABLE_TELEGRAM=1 задай TELEGRAM_TOKEN в локальном .env');
}
mkdirSync(join(root, '.data'), { recursive: true, mode: 0o700 });
const secretFile = join(root, '.unified-secret');
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
const key = process.env.UNIFIED_SERVICE_KEY || readFileSync(secretFile, 'utf8').trim();
const env = { ...process.env, UNIFIED_SERVICE_KEY: key,
  CORE_URL: `http://127.0.0.1:${corePort}`, IDEAS_URL: `http://127.0.0.1:${ideasPort}` };
const coreEnv = { ...env, APP_SECRET: key, DATABASE_URL: process.env.CORE_DATABASE_URL || 'sqlite:///' + join(root, '.data/core.sqlite').replaceAll('\\', '/'),
  UPLOAD_DIR: join(root, '.data/core-uploads') };
const ideasEnv = { ...env, SECRET_KEY: key, DATABASE_URL: ideasDsn, PORT: String(ideasPort), HOST: '127.0.0.1' };
const setup = spawnSync(py, ['-c', 'from database import initialize; initialize()'], {
  cwd: join(root, 'services/daniil'), env: ideasEnv, stdio: 'inherit' });
if (setup.status !== 0) throw new Error('Не удалось создать таблицы PostgreSQL; проверь подключение');
const children = [];
let stopping = false;
function stop() { if (stopping) return; stopping = true; for (const child of children) child.kill(); }
function start(command, args, cwd, environment) {
  const child = spawn(command, args, { cwd, env: environment, stdio: 'inherit' });
  children.push(child);
  child.on('error', () => { process.exitCode = 1; stop(); });
  child.on('exit', code => { if (!stopping) { process.exitCode = code || 1; stop(); } });
}
// External delivery is explicitly enabled in the local, untracked configuration.
start(py, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(corePort)], join(root, 'services/core'), coreEnv);
start(py, ['app.py'], join(root, 'services/daniil'), ideasEnv);
start(process.execPath, ['server/index.mjs'], root, { ...env, PORT: String(webPort) });
if (process.env.ENABLE_NOTIFICATIONS === '1') {
  if (process.env.SMTP_LOCAL === '1') start(py, ['mail_server.py'], join(root, 'services/daniil'), ideasEnv);
  start(py, ['worker.py'], join(root, 'services/daniil'), ideasEnv);
}
if (process.env.ENABLE_TELEGRAM === '1') start(py, ['bot.py'], join(root, 'services/daniil'), ideasEnv);
process.on('SIGINT', stop); process.on('SIGTERM', stop);
console.log(`Общий адрес: http://127.0.0.1:${webPort} (дождись запуска трёх серверов)`);
