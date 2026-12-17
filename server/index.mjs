import express from 'express';
import compression from 'compression';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MulterError } from 'multer';
import { openDatabase } from './database.mjs';
import { projectRoutes } from './projects.mjs';
import { proposalRoutes } from './proposals.mjs';
import { protectRequests, security } from './security.mjs';
import { HttpError, profileData } from './validation.mjs';
import { unifiedRoutes } from './unified.mjs';
import { adminRoutes } from './admin.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
const loopback = new Set(['127.0.0.1', '::1', 'localhost']);

function realLocation(path) {
  return existsSync(path) ? realpathSync(path) : join(realLocation(dirname(path)), relative(dirname(path), path));
}

function within(parent, child) {
  const distance = relative(parent, child);
  return distance.split(/[\\/]/)[0] !== '..' && !isAbsolute(distance);
}

export function validateDataDir(dataDir) {
  const project = realLocation(root);
  const requested = resolve(dataDir);
  const location = realLocation(requested);
  const privateRoot = join(project, '.data');
  if ([dist, join(root, 'public')].some((folder) => within(folder, requested) || within(realLocation(folder), location)) ||
      (within(project, location) && !within(privateRoot, location)) || within(location, project)) {
    throw new Error('DATA_DIR должен находиться в .data или вне каталога приложения, за пределами публичных файлов.');
  }
}

function setting(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Некорректная настройка ${name}.`);
  return value;
}

export function createApp({
  dataDir = resolve(root, process.env.DATA_DIR ?? '.data'),
  port = setting('PORT', 3000, 1, 65535),
  allowedOrigins = process.env.APP_ORIGINS?.split(',').map((item) => item.trim()).filter(Boolean) ??
    [`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173', 'http://localhost:5173'],
  production = process.env.NODE_ENV === 'production',
  secureCookies = production || process.env.SECURE_COOKIE === '1',
  trustLoopbackProxy = process.env.TRUST_LOOPBACK_PROXY === '1'
} = {}) {
  validateDataDir(dataDir);
  if (production && (!secureCookies || !allowedOrigins.length ||
      allowedOrigins.some((origin) => !origin.startsWith('https://') || new URL(origin).origin !== origin))) {
    throw new Error('Для рабочего запуска настрой APP_ORIGINS точными HTTPS-адресами.');
  }
  const app = express();
  const db = openDatabase(dataDir, { demo: !production });
  const api = express.Router({ caseSensitive: true });
  const limits = { maxFiles: setting('MAX_FILES', 5, 1, 15),
    maxBytes: setting('MAX_FILE_MB', 10, 1, 20) * 1024 * 1024 };

  app.disable('x-powered-by');
  app.disable('etag');
  app.enable('case sensitive routing');
  if (trustLoopbackProxy) app.set('trust proxy', 'loopback');
  app.use(compression({ filter: (request, response) =>
    !/\/session\/?$|\/attachments(?:\/|$)/.test(request.path) && compression.filter(request, response) }));
  app.use((request, response, next) => {
    response.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
    if (secureCookies && request.secure) response.set('Strict-Transport-Security', 'max-age=31536000');
    if (secureCookies && !request.secure) {
      response.set('Cache-Control', 'no-store');
      return next(new HttpError(403, 'Требуется подключение по HTTPS.'));
    }
    next();
  });
  api.use(protectRequests(new Set(allowedOrigins)));
  api.get('/health', (_request, response) => response.json({ status: 'ok' }));
  api.use(express.json({ limit: '64kb' }));
  security(api, db, { secureCookies, demo: !production });
  adminRoutes(api, db);
  unifiedRoutes(api, app, db, root);
  api.use((request, _response, next) => {
    if (request.account.role === 'admin') return next(new HttpError(403, 'У администратора нет доступа к учебным проектам.'));
    next();
  });
  api.put('/profile', (request, response) => {
    const profile = profileData(request.body, request.account.role);
    db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify(profile), request.account.id);
    response.json({ ...request.account, profile });
  });
  api.get('/limits', (_request, response) => response.json(limits));
  proposalRoutes(api, db, limits);
  projectRoutes(api, db, setting('REMINDER_DAYS', 3, 0, 30));
  api.use((_request, _response, next) => next(new HttpError(404, 'Запрошенный раздел API не найден.')));
  app.use('/api', api);

  if (existsSync(join(dist, 'index.html'))) {
    app.use((request, response, next) => {
      let connect = "'self'";
      try {
        const { apiBaseUrl } = JSON.parse(readFileSync(join(dist, 'config.json'), 'utf8'));
        if (apiBaseUrl === '/api' || apiBaseUrl === '/api/') {
          const board = /^\/projects\/(\d+)\/?$/.exec(request.path);
          if (board && request.method === 'GET') {
            response.set('Link', `</api/projects/${board[1]}/bootstrap>; rel=preload; as=fetch; crossorigin=use-credentials`);
          }
        } else {
          const url = new URL(apiBaseUrl);
          if (['http:', 'https:'].includes(url.protocol)) connect += ` ${url.origin}`;
        }
      } catch {
        // Относительный адрес по умолчанию использует тот же источник.
      }
      response.set('Content-Security-Policy', `default-src 'self'; connect-src ${connect}; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
      next();
    });
    app.get('/config.json', (_request, response) => response.set('Cache-Control', 'no-store').sendFile(join(dist, 'config.json')));
    app.use('/assets', express.static(join(dist, 'assets'), { dotfiles: 'deny', index: false, redirect: false }));
    app.get(['/', '/profile', '/proposals', '/proposals/:id', '/projects', '/projects/:id', '/admin', '/technical-tasks', '/ideas'], (_request, response) =>
      response.set('Cache-Control', 'no-store').sendFile(join(dist, 'index.html')));
  }
  app.use((_request, response) => response.status(404).end());

  app.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error instanceof MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE' ? 'Файл превышает допустимый размер.'
        : 'Прикрепи один файл за запрос.';
      return response.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 422).json({ message });
    }
    if (error instanceof HttpError) return response.status(error.status).json({ message: error.message, fields: error.fields });
    if (error.type === 'entity.too.large') return response.status(413).json({ message: 'Слишком большой объём данных.' });
    if (error instanceof SyntaxError && error.status === 400) return response.status(400).json({ message: 'Некорректный формат данных.' });
    if (error.status === 404) return response.status(404).json({ message: 'Файл не найден.' });
    const incident = randomUUID();
    console.error(JSON.stringify({ event: 'request_failed', incident }));
    return response.status(500).json({ message: 'Ошибка сервера. Попробуй ещё раз.', incident });
  });
  return { app, db };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = setting('PORT', 3000, 1, 65535);
  const dataDir = resolve(root, process.env.DATA_DIR ?? '.data');
  const host = process.env.HOST ?? '127.0.0.1';
  if (!loopback.has(host)) throw new Error('Express должен слушать только loopback. Для доступа извне используй HTTPS-прокси.');
  const { app, db } = createApp({ port, dataDir });
  const server = app.listen({ port, host }, () => {
    console.log(`СПбИЭиУ Tech: http://${host}:${port}`);
    if (process.env.NODE_ENV !== 'production') console.log('Демонстрационные учётные записи хранятся в закрытой папке данных.');
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.once('error', (error) => { console.error(error.message); db.close(); process.exitCode = 1; });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => db.close()));
  }
}
