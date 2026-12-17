import { createHmac, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transaction, appendActivity } from './database.mjs';
import { HttpError, profileData } from './validation.mjs';

export function unifiedRoutes(api, app, db, root) {
  const key = process.env.UNIFIED_SERVICE_KEY;
  if (!key) return;
  if (key.length < 32) throw new Error('UNIFIED_SERVICE_KEY must contain at least 32 characters');
  const targets = { core: process.env.CORE_URL || 'http://127.0.0.1:8000',
    ideas: process.env.IDEAS_URL || 'http://127.0.0.1:8093' };
  for (const [service, value] of Object.entries(targets)) {
    const u = new URL(value);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || u.protocol !== 'http:' || u.username || u.password || u.search || u.hash || u.pathname !== '/') {
      throw new Error('Integration backends must be local HTTP origins');
    }
    targets[service] = u.origin;
  }
  db.exec(`CREATE TABLE IF NOT EXISTS unified_projects (
    core_task_id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL UNIQUE REFERENCES projects(id),
    idea_id INTEGER UNIQUE, team_id INTEGER);`);
  function subject(account) { return `egor:${account.role === 'admin' ? 'admin' : 'user'}:${account.id}`; }
  function assertion(account, service, method, path) {
    const students = account.role === 'teacher' ? db.prepare('SELECT student_id FROM teacher_assignments WHERE teacher_id=?')
      .all(account.id).map(r => `egor:user:${r.student_id}`) : [];
    const body = Buffer.from(JSON.stringify({ sub: subject(account), role: account.role,
      name: account.profile.fullName, students, profile: {
        email: account.email, course: Number(account.profile.course) || 1,
        skills: [...new Set((account.profile.skills || []).map(s => s.trim().toLowerCase()))],
        free_hours: account.profile.freeHours ?? 0, email_enabled: account.profile.emailEnabled === true
      }, aud: service, method, path,
      exp: Math.floor(Date.now() / 1000) + 30 })).toString('base64url');
    return body + '.' + createHmac('sha256', key).update(body).digest('hex');
  }
  async function call(account, service, method, target, body, type = 'application/json') {
    const url = new URL(target, targets[service]);
    if (url.origin !== targets[service]) throw new HttpError(400, 'Недопустимый адрес');
    try {
      const response = await fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { 'X-Unified-Identity': assertion(account, service, method, url.pathname),
          ...(body !== undefined ? { 'Content-Type': type } : {}) },
        body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
      if (response.status >= 300 && response.status < 400) throw new Error('Backend redirect');
      const chunks = []; let size = 0;
      if (response.body) for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 3 * 1024 * 1024) throw new Error('Oversize backend response');
        chunks.push(chunk);
      }
      return { status: response.status, headers: response.headers, bytes: Buffer.concat(chunks) };
    } catch { throw new HttpError(502, 'Модуль недоступен. Проверьте запуск серверов.'); }
  }
  async function data(account, service, method, target, body) {
    const r = await call(account, service, method, target, body);
    const parsed = JSON.parse(r.bytes.toString());
    if (r.status >= 400) throw new HttpError(r.status, parsed.detail || parsed.error || 'Ошибка модуля');
    return parsed;
  }
  const corePaths = /^(?:\/health|\/me|\/projects(?:\/\d+\/tasks)?|\/tasks\/\d+(?:\/(?:version|submit|status|comments|attachments(?:\/\d+)?))?|\/integration\/tasks(?:\/\d+)?)$/;
  const ideaPaths = /^\/api\/(?:session|ideas(?:\/\d+(?:\/(?:vote|subscribe|comments|convert))?)?|students|openings(?:\/\d+\/(?:recommendations|applications))?|applications(?:\/\d+\/decision)?|teams(?:\/\d+)?|notifications(?:\/\d+\/read)?|profile|bot\/link|reports|moderation(?:\/\d+)?)$/;
  async function proxy(req, res, service, prefix) {
    const url = new URL(req.originalUrl, 'http://local');
    const target = url.pathname.slice(prefix.length);
    if (!(service === 'core' ? corePaths : ideaPaths).test(target)) throw new HttpError(404, 'Маршрут модуля не найден');
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) throw new HttpError(405, 'Метод не поддерживается');
    if (service === 'core' && req.account.role !== 'student' && req.method === 'POST' && target === '/projects') {
      throw new HttpError(403, 'Проект создаёт студент');
    }
    if (service === 'ideas' && /\/convert$/.test(target) && req.account.role !== 'student') throw new HttpError(403, 'Преобразование идеи доступно студенту');
    let body;
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.body !== undefined) body = req.body;
      else {
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 3 * 1024 * 1024) throw new HttpError(413, 'Превышен размер запроса');
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
    }
    // Both profile forms write to the same authoritative Express profile.
    // The following signed request synchronizes it into the ideas service.
    if (service === 'ideas' && target === '/api/profile' && req.method === 'PATCH') {
      if (req.account.role === 'admin') throw new HttpError(403, 'Администратор управляет аккаунтами в разделе пользователей');
      const validated = profileData({ ...req.account.profile,
        faculty: req.account.profile.faculty || '—', course: req.account.profile.course || '1', skills: body?.skills,
        freeHours: typeof body?.free_hours === 'string' && /^\d{1,2}$/.test(body.free_hours)
          ? Number(body.free_hours) : body?.free_hours,
        emailEnabled: body?.email_enabled }, req.account.role);
      const clean = { ...req.account.profile, skills: validated.skills,
        freeHours: validated.freeHours, emailEnabled: validated.emailEnabled };
      db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify(clean), req.account.id);
      req.account.profile = clean;
    }
    const r = await call(req.account, service, req.method, target + url.search, body, req.get('content-type') || 'application/json');
    if (service === 'ideas' && /^\/api\/ideas\/\d+\/convert$/.test(target) && r.status < 300) {
      const id = Number(target.split('/')[3]);
      const idea = await data(req.account, 'ideas', 'GET', `/api/ideas/${id}`);
      const task = await data(req.account, 'core', 'POST', `/integration/ideas/${id}`, {
        title: idea.title, description: idea.body, goals: '', requirements: '', tech_stack: idea.tags.join(', '),
        deadline: '', expected_result: '', team_roles: '' });
      return res.status(r.status).json({ ...JSON.parse(r.bytes.toString()), technical_task_id: task.id });
    }
    res.status(r.status).set('Content-Type', r.headers.get('content-type') || 'application/json');
    if (r.headers.has('content-disposition')) res.set('Content-Disposition', r.headers.get('content-disposition'));
    res.set('X-Content-Type-Options', 'nosniff').send(r.bytes);
  }
  api.use('/integrations/core', (req, res) => proxy(req, res, 'core', '/api/integrations/core'));
  api.use('/integrations/ideas', (req, res) => proxy(req, res, 'ideas', '/api/integrations/ideas'));
  api.get('/unified/status', async (req, res) => {
    const outcomes = await Promise.all(['core', 'ideas'].map(async service => {
      try { return { service, ...(await data(req.account, service, 'GET', '/health')) }; }
      catch { return { service, status: 'unavailable' }; }
    }));
    res.json({ services: outcomes });
  });
  api.post('/unified/tasks/:id/publish', async (req, res) => {
    if (req.account.role !== 'student') throw new HttpError(403, 'Рабочую область создаёт автор');
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Неверный номер ТЗ');
    const t = await data(req.account, 'core', 'GET', `/integration/tasks/${id}`);
    if (t.status !== 'accepted' || t.author_subject !== subject(req.account)) throw new HttpError(409, 'Нужно принятое собственное ТЗ');
    const teacher = db.prepare('SELECT teacher_id FROM teacher_assignments WHERE student_id=?').get(req.account.id);
    if (!teacher) throw new HttpError(409, 'Администратор должен назначить преподавателя');
    let team;
    if (t.source_idea_id) team = (await data(req.account, 'ideas', 'GET', `/api/ideas/${t.source_idea_id}`)).project?.team_id;
    const result = transaction(db, () => {
      const old = db.prepare('SELECT workspace_id FROM unified_projects WHERE core_task_id=?').get(id);
      if (old) return old.workspace_id;
      const v = t.versions.at(-1);
      const fields = { title: v.title, description: v.description, goals: v.goals,
        requirements: v.requirements, stack: v.tech_stack, due: v.deadline,
        outcome: v.expected_result, roles: v.team_roles };
      const proposal = db.prepare(`INSERT INTO proposals(owner_id,teacher_id,fields,status,decision,updated_at)
        VALUES (?,?,?,'accepted',?,?)`).run(req.account.id, teacher.teacher_id, JSON.stringify(fields),
        `Согласовано в FastAPI: ТЗ ${id}, версия ${t.current_version}`, new Date().toISOString());
      const workspace = Number(db.prepare('INSERT INTO projects(proposal_id,owner_id,teacher_id,title) VALUES (?,?,?,?)')
        .run(Number(proposal.lastInsertRowid), req.account.id, teacher.teacher_id, v.title).lastInsertRowid);
      db.prepare('INSERT INTO unified_projects(core_task_id,workspace_id,idea_id,team_id) VALUES (?,?,?,?)')
        .run(id, workspace, t.source_idea_id, team || null);
      appendActivity(db, workspace, req.account.id, `Создано из согласованного ТЗ №${id}`);
      return workspace;
    });
    res.status(201).json({ workspace_id: result, core_task_id: id });
  });
  // Native proposals are kept for reading/import compatibility, but no second writable source of truth.
  api.use('/proposals', (req, _res, next) => {
    if (req.method !== 'GET') return next(new HttpError(409, 'Используйте раздел «ТЗ и версии»'));
    next();
  });
  // Team membership is read from the teams service, never from a browser-provided ID.
  api.use(async (req, _res, next) => {
    req.unifiedProjectIds = [];
    req.unifiedProposalIds = [];
    if (req.account.role === 'student' && /^\/(?:projects|proposals)(?:\/|$)/.test(req.path)) {
      try {
        const teams = await data(req.account, 'ideas', 'GET', '/api/teams');
        const teamIds = new Set(teams.items.map(t => t.id));
        const shared = db.prepare(`SELECT u.workspace_id,u.team_id,p.proposal_id FROM unified_projects u
          JOIN projects p ON p.id=u.workspace_id WHERE u.team_id IS NOT NULL`).all().filter(r => teamIds.has(r.team_id));
        req.unifiedProjectIds = shared.map(r => r.workspace_id);
        req.unifiedProposalIds = shared.map(r => r.proposal_id);
      } catch { /* Fail closed for shared projects; owners still use their original permissions. */ }
    }
    next();
  });
  // Host the original ideas/team UI at the same origin; API traffic uses the authenticated gateway.
  async function authenticated(req) {
    const token = (req.headers.cookie || '').split(';').map(x => x.trim())
      .find(x => x.startsWith('spbieiu_session='))?.slice('spbieiu_session='.length);
    if (!token || !/^[\w-]{43}$/.test(token)) return false;
    const digest = createHash('sha256').update(token).digest('hex');
    return Boolean(db.prepare('SELECT 1 FROM sessions WHERE token=? AND expiration>?').get(digest, Date.now()));
  }
  app.get(['/community/', '/community/static/app.js', '/community/static/app.css'], async (req, res, next) => {
    try {
      if (!await authenticated(req)) return res.redirect('/');
      const name = req.path.endsWith('.js') ? 'static/app.js' : req.path.endsWith('.css') ? 'static/app.css' : 'templates/index.html';
      let text = await readFile(join(root, 'services/daniil', name), 'utf8');
      if (name.endsWith('.html')) text = text.replaceAll('/static/', '/community/static/');
      if (name.endsWith('.js')) {
        text = text.replace('state.user?.id===i.author_id&&!i.project?', 'state.user?.id===i.author_id?');
        text = text.replace('Создать проект и команду</button>', 'Создать / открыть ТЗ</button>');
        text = text.replace("await api(`/api/ideas/${id}/convert`,'POST',{});flash('Проект и команда созданы');detail(id)",
          "const converted=await api(`/api/ideas/${id}/convert`,'POST',{});window.top.location.href='/technical-tasks?task='+converted.technical_task_id");
        text = text.replace('fetch(url,{method,headers:', "fetch('/api/integrations/ideas'+url,{method,headers:");
        text = text.replace("'Content-Type':'application/json'", "'Content-Type':'application/json','X-Spbieiu-Request':'1'");
        text = text.replace("await api('/api/logout','POST',{});state=await api('/api/session');account();route()", "await fetch('/api/session',{method:'DELETE',headers:{'X-Spbieiu-Request':'1'}});window.top.location.href='/'");
      }
      res.set('X-Frame-Options', 'SAMEORIGIN');
      res.set('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'");
      res.type(name.endsWith('.js') ? 'js' : name.endsWith('.css') ? 'css' : 'html').send(text);
    } catch (e) { next(e); }
  });
}
