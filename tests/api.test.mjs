import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { createBackup, restoreBackup } from '../scripts/backup.mjs';
import { openDatabase } from '../server/database.mjs';
import { createApp } from '../server/index.mjs';

const parent = resolve('.data');
const acceptedOrigin = 'http://127.0.0.1:5173';

async function fixture(t) {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'api-test-'));
  let current;
  async function boot(options) {
    const { app, db } = createApp({ dataDir: dir, allowedOrigins: [acceptedOrigin], ...options });
    const server = await new Promise((ok, fail) => {
      const http = app.listen(0, '127.0.0.1', () => ok(http));
      http.on('error', fail);
    });
    current = { db, server, base: `http://127.0.0.1:${server.address().port}/api` };
  }
  async function close() {
    if (!current) return;
    const { server, db } = current;
    current = undefined;
    await new Promise((ok) => server.close(ok));
    db.close();
  }
  t.after(async () => {
    await close();
    if (dirname(resolve(dir)) === parent && dir.startsWith(join(parent, 'api-test-'))) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  await boot();
  const accounts = Object.fromEntries(readFileSync(join(dir, 'demo-accounts.txt'), 'utf8')
    .trim().split('\n').map((line) => line.split(': ')));
  const [adminEmail, adminPassword] = readFileSync(join(dir, 'admin-account.txt'), 'utf8').trim().split(': ');
  accounts[adminEmail] = adminPassword;

  async function request(path, { method = 'GET', body, token, origin = acceptedOrigin, headers = {}, guard = true } = {}) {
    const form = body instanceof FormData;
    const response = await fetch(current.base + path, {
      method,
      headers: {
        ...(origin === null ? {} : { Origin: origin }),
        ...(guard && !['GET', 'HEAD', 'OPTIONS'].includes(method) ? { 'X-Spbieiu-Request': '1' } : {}),
        ...(token ? { Cookie: token } : {}),
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body)
    });
    const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : undefined;
    return { response, status: response.status, json };
  }

  async function login(role) {
    const email = `${role}@demo.local`;
    const result = await request('/session', { method: 'POST', body: { email, password: accounts[email] } });
    assert.equal(result.status, 200);
    assert.equal(result.json.role, role);
    const cookie = result.response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    return cookie.split(';')[0];
  }
  return { request, login, dir, accounts, get db() { return current.db; },
    restart: async (options) => { await close(); await boot(options); } };
}

const sample = {
  title: 'Проверка сквозного сценария', description: 'Проверка формы и согласования заявки.',
  goals: 'Проверить клиент и API', requirements: 'Хранить данные', stack: 'React и Express',
  due: '2027-01-15', outcome: 'Подтверждённое ТЗ', roles: 'Студент и преподаватель'
};

test('Администратор создаёт индивидуальные учётные записи и назначает преподавателя', async (t) => {
  const { request, login, db } = await fixture(t);
  const admin = await login('admin');
  const student = await login('student');
  const teacher = await login('teacher');
  assert.equal((await request('/admin/users')).status, 401);
  assert.equal((await request('/admin/users', { token: student })).status, 403);
  assert.equal((await request('/admin/users', { token: teacher, method: 'POST', body: {} })).status, 403);
  assert.equal((await request('/projects', { token: admin })).status, 403);
  assert.equal((await request('/proposals', { token: admin })).status, 403);
  const credentials = { email: 'ivanova@test.local', password: 'TestTeacherPassword-01',
    role: 'teacher', fullName: 'Иванова Анна Сергеевна' };
  const created = await request('/admin/users', { token: admin, method: 'POST', body: credentials });
  assert.equal(created.status, 201);
  assert.equal(created.json.fullName, credentials.fullName);
  assert.equal('password' in created.json, false);
  assert.equal((await request('/admin/users', { token: admin, method: 'POST', body: credentials })).status, 409);
  const studentData = { role: 'student', email: 'petrov@test.local', fullName: 'Петров Пётр Иванович',
    password: 'TestStudentPassword-01', teacherId: created.json.id };
  assert.equal((await request('/admin/users', { token: admin, method: 'POST', body: { ...studentData, teacherId: 999999 } })).status, 422);
  const createdStudent = await request('/admin/users', { token: admin, method: 'POST', body: studentData });
  assert.equal(createdStudent.status, 201);
  assert.equal(createdStudent.json.teacherName, credentials.fullName);
  const userRow = db.prepare('SELECT password FROM users WHERE email=?').get(studentData.email);
  assert.notEqual(userRow.password, studentData.password);
  const list = await request('/admin/users', { token: admin });
  assert.equal(list.status, 200);
  assert.equal(list.json.some(user => 'password' in user), false);
  const signIn = async (email, password) => {
    const result = await request('/session', { method: 'POST', body: { email, password } });
    return { status: result.status, token: result.response.headers.get('set-cookie')?.split(';')[0], user: result.json };
  };
  const newTeacher = await signIn(credentials.email, credentials.password);
  const newStudent = await signIn(studentData.email, studentData.password);
  assert.equal(newTeacher.status, 200);
  assert.equal(newStudent.status, 200);
  assert.equal(newStudent.user.profile.fullName, studentData.fullName);
  const proposal = await request('/proposals', { token: newStudent.token, method: 'POST', body: sample });
  assert.equal(proposal.status, 201);
  const path = `/proposals/${proposal.json.id}`;
  assert.equal((await request(path + '/submit', { token: newStudent.token, method: 'POST', body: sample })).status, 200);
  assert.equal((await request(path, { token: newTeacher.token })).status, 200);
  assert.equal((await request(path, { token: teacher })).status, 404);
  assert.equal((await request(`/admin/users/${createdStudent.json.id}/password`, {
    token: admin, method: 'PUT', body: { password: 'ReplacementPassword-02' }
  })).status, 204);
  assert.equal((await request('/session', { token: newStudent.token })).status, 401);
  assert.equal((await signIn(studentData.email, studentData.password)).status, 401);
  assert.equal((await signIn(studentData.email, 'ReplacementPassword-02')).status, 200);
});

test('Вход, права, сохранение профиля и выход', async (t) => {
  const { request, login } = await fixture(t);
  assert.equal((await request('/proposals')).status, 401);
  assert.equal((await request('/session', {
    method: 'POST', body: { email: 'student@demo.local', password: 'wrong-password' }
  })).status, 401);
  const token = await login('student');
  const current = (await request('/session', { token })).json;
  assert.equal((await request('/profile', {
    method: 'PUT', token, origin: null, guard: false, body: current.profile
  })).status, 403);
  assert.equal((await request('/profile', {
    method: 'PUT', token, origin: 'https://other.invalid', body: current.profile
  })).status, 403);
  const changed = await request('/profile', {
    method: 'PUT', token, body: { ...current.profile, skills: ['SQLite'], links: ['https://example.com/portfolio'] }
  });
  assert.equal(changed.status, 200);
  assert.deepEqual((await request('/session', { token })).json.profile.skills, ['SQLite']);
  for (const freeHours of [-1, 41, 1.5, '8']) {
    assert.equal((await request('/profile', { method: 'PUT', token,
      body: { ...current.profile, freeHours } })).status, 422);
  }
  assert.equal((await request('/profile', { method: 'PUT', token,
    body: { ...current.profile, emailEnabled: 'yes' } })).status, 422);
  const badLink = await request('/profile', {
    method: 'PUT', token, body: { ...current.profile, links: ['mailto:demo@example.com'] }
  });
  assert.equal(badLink.status, 422);
  assert.equal((await request('/session', { method: 'DELETE', token })).status, 204);
  assert.equal((await request('/session', { token })).status, 401);
});

test('Черновик, проверка вложений, доработка, решение и повторный запуск', async (t) => {
  const app = await fixture(t);
  const { request, login, restart } = app;
  const student = await login('student');
  const teacher = await login('teacher');
  const created = await request('/proposals', { method: 'POST', token: student, body: { title: sample.title } });
  assert.equal(created.status, 201);
  const path = `/proposals/${created.json.id}`;
  assert.equal((await request(path, { token: teacher })).status, 404);
  assert.equal((await request(path + '/submit', { method: 'POST', token: student, body: { title: sample.title } })).status, 422);
  assert.equal((await request(path, { method: 'PUT', token: student, body: { ...sample, due: '2027-02-31' } })).status, 422);
  const invalid = new FormData();
  invalid.set('file', new Blob(['not a PDF']), 'bad.pdf');
  assert.equal((await request(path + '/attachments', { method: 'POST', token: student, body: invalid })).status, 422);
  const file = new FormData();
  const pdf = '%PDF-1.4\n%%EOF\n';
  file.set('file', new Blob([pdf], { type: 'application/pdf' }), 'задание.pdf');
  const uploaded = await request(path + '/attachments', { method: 'POST', token: student, body: file });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.json.attachments[0].name, 'задание.pdf');
  const filePath = path + '/attachments/' + uploaded.json.attachments[0].id;
  assert.equal((await request(filePath, { token: teacher })).status, 404);
  await restart();
  assert.equal(await (await request(filePath, { token: student })).response.text(), pdf);
  assert.equal(app.db.prepare('SELECT count(*) AS total FROM attachment_contents').get().total, 1);
  assert.equal((await request(path + '/submit', { method: 'POST', token: student, body: sample })).json.status, 'review');
  assert.equal(await (await request(filePath, { token: teacher })).response.text(), pdf);
  assert.equal((await request(path + '/decision', { method: 'POST', token: student, body: { status: 'accepted' } })).status, 403);
  const revision = await request(path + '/decision', { method: 'POST', token: teacher, body: { status: 'revision', comment: 'Уточни сроки.' } });
  assert.equal(revision.json.status, 'revision');
  assert.equal(revision.json.decision, 'Уточни сроки.');
  assert.equal((await request(path + '/submit', { method: 'POST', token: student, body: sample })).status, 200);
  const results = await Promise.all([0, 1].map(() => request(path + '/decision', {
    method: 'POST', token: teacher, body: { status: 'accepted' }
  })));
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  const accepted = results.find((result) => result.status === 200).json;
  assert.ok(accepted.projectId);
  assert.equal((await request(`/projects/${accepted.projectId}`, { token: teacher })).json.proposalId, created.json.id);
});

test('Изоляция чужих записей, вложений и вложенных ресурсов', async (t) => {
  const app = await fixture(t);
  const { request, login, accounts } = app;
  for (const role of ['student', 'teacher']) {
    app.db.prepare(`INSERT INTO users(email,role,password,profile)
      SELECT ?,role,password,profile FROM users WHERE email=?`).run(`another-${role}@test.local`, `${role}@demo.local`);
  }
  const loginOther = async (role) => {
    const result = await request('/session', {
      method: 'POST', body: { email: `another-${role}@test.local`, password: accounts[`${role}@demo.local`] }
    });
    assert.equal(result.status, 200);
    return result.response.headers.get('set-cookie').split(';')[0];
  };
  const student = await login('student');
  const teacher = await login('teacher');
  const otherStudent = await loginOther('student');
  const otherTeacher = await loginOther('teacher');
  const own = (await request('/proposals', { method: 'POST', token: student, body: sample })).json.id;
  assert.equal((await request('/proposals', { method: 'POST', token: otherStudent, body: sample })).status, 409);
  app.db.exec(`INSERT INTO teacher_assignments(student_id,teacher_id)
    SELECT s.id,t.id FROM users s CROSS JOIN users t
    WHERE s.email='another-student@test.local' AND t.email='another-teacher@test.local'`);
  const other = (await request('/proposals', { method: 'POST', token: otherStudent, body: sample })).json.id;
  const path = `/proposals/${own}`;
  const upload = new FormData();
  upload.set('file', new Blob(['%PDF-1.4\n%%EOF\n']), 'test.pdf');
  const attached = await request(path + '/attachments', { token: student, method: 'POST', body: upload });
  const fileId = attached.json.attachments[0].id;
  const download = path + '/attachments/' + fileId;
  assert.match((await request(download, { token: student })).response.headers.get('content-disposition'), /^attachment/);
  assert.match((await request(download, { token: student, method: 'HEAD' })).response.headers.get('cache-control'), /private, no-store/);
  assert.equal((await request(download)).status, 401);
  assert.equal((await request(download, { token: otherStudent })).status, 404);
  assert.equal((await request(`/proposals/${other}/attachments/${fileId}`, { token: otherStudent })).status, 404);
  assert.equal((await request(`/proposals/${other}/attachments/${fileId}`, { token: otherStudent, method: 'DELETE' })).status, 404);
  assert.equal((await request(path, { token: otherStudent, method: 'PUT', body: sample })).status, 404);
  assert.equal((await request(path + '/attachments', { token: otherStudent, method: 'POST', body: upload })).status, 404);
  assert.deepEqual((await request('/proposals', { token: otherStudent })).json.map((p) => p.id), [other]);
  assert.equal((await request(path + '/submit', { token: student, method: 'POST', body: sample })).status, 200);
  assert.equal((await request(download, { token: teacher })).status, 200);
  assert.equal((await request(download, { token: otherTeacher })).status, 404);
  assert.equal((await request(path + '/decision', { token: otherTeacher, method: 'POST', body: { status: 'accepted' } })).status, 404);
  const projectId = (await request(path + '/decision', { token: teacher, method: 'POST', body: { status: 'accepted' } })).json.projectId;
  const base = `/projects/${projectId}`;
  const empty = (await request(base, { token: student })).json;
  assert.equal(empty.nextTask, null);
  assert.equal(empty.nextMilestone, null);
  assert.deepEqual(empty.reminders, []);
  assert.equal((await request(base + '/bootstrap', { token: otherTeacher })).status, 404);
  assert.equal((await request(base + '/tasks', { token: otherStudent, method: 'POST', body: {} })).status, 404);
  assert.deepEqual((await request('/projects', { token: otherStudent })).json, []);
  const example = (await request('/projects/1', { token: student })).json;
  assert.equal((await request(base + '/stages/' + example.stages[0].id + '/report', { token: student, method: 'PUT', body: {} })).status, 404);
  assert.equal((await request(base + '/tasks/' + example.tasks[0].id, { token: student, method: 'PATCH', body: { status: 'done' } })).status, 404);
  assert.equal((await request(base + '/milestones/' + example.milestones[0].id, { token: student, method: 'PATCH', body: { done: true } })).status, 404);
});

test('Ограничение входа переживает перезапуск, рабочий режим требует HTTPS', async (t) => {
  const app = await fixture(t);
  const { request, restart, accounts } = app;
  const student = 'student@demo.local';
  const wrong = { method: 'POST', body: { email: student, password: 'no' } };
  for (let attempt = 0; attempt < 12; attempt += 1) assert.equal((await request('/session', wrong)).status, 401);
  await restart();
  assert.equal((await request('/session', wrong)).status, 429);
  app.db.prepare('DELETE FROM login_attempts').run();
  app.db.prepare(`INSERT INTO users(email,role,password,profile)
    SELECT 'owner@test.local',role,password,profile FROM users WHERE email=?`).run(student);
  const origin = 'https://test.example';
  await restart({ production: true, trustLoopbackProxy: true, allowedOrigins: [origin] });
  assert.equal((await request('/health', { origin })).status, 403);
  const headers = { 'X-Forwarded-Proto': 'https' };
  const signIn = { method: 'POST', origin, headers, body: { email: student, password: accounts[student] } };
  assert.equal((await request('/session', signIn)).status, 401);
  const secure = await request('/session', { ...signIn, body: { ...signIn.body, email: 'owner@test.local' } });
  assert.equal(secure.status, 200);
  for (const name of ['Secure', 'HttpOnly', 'SameSite=Lax']) assert.ok(secure.response.headers.get('set-cookie').includes(name));
  assert.ok(secure.response.headers.has('strict-transport-security'));
  assert.equal(secure.response.headers.get('cache-control'), 'private, no-store');
  const preflight = await request('/profile', { method: 'OPTIONS', origin, headers });
  assert.equal(preflight.status, 204);
  assert.match(preflight.response.headers.get('access-control-allow-headers'), /X-Spbieiu-Request/);
  const stranger = await request('/profile', { method: 'OPTIONS', origin: 'https://other.invalid', headers });
  assert.equal(stranger.response.headers.get('access-control-allow-origin'), null);
  assert.equal(stranger.status, 403);
});

test('Идемпотентность, перенос старого файла и откат удаления', async (t) => {
  const app = await fixture(t);
  const { request, login, dir, restart } = app;
  const token = await login('student');
  const headers = { 'Idempotency-Key': randomUUID() };
  const creation = { token, method: 'POST', headers, body: sample };
  const [first, second] = await Promise.all([request('/proposals', creation), request('/proposals', creation)]);
  assert.equal(first.status, 201);
  assert.equal(first.json.id, second.json.id);
  assert.equal((await request('/proposals', { ...creation, body: { ...sample, title: 'Другое ТЗ' } })).status, 409);
  const id = first.json.id;
  const path = `/proposals/${id}/attachments`;
  const pdf = '%PDF-1.4\n%%EOF\n';
  const key = randomUUID();
  mkdirSync(join(dir, 'uploads'));
  writeFileSync(join(dir, 'uploads', key), pdf);
  const file = app.db.prepare(`INSERT INTO attachments(proposal_id,name,mime,size,storage_key)
    VALUES (?,?, 'application/pdf',?,?)`).run(id, 'legacy.pdf', pdf.length, key);
  await restart();
  const download = `${path}/${file.lastInsertRowid}`;
  assert.equal(await (await request(download, { token })).response.text(), pdf);
  const form = new FormData();
  form.set('file', new Blob([pdf]), 'new.pdf');
  const send = { token, method: 'POST', headers: { 'Idempotency-Key': randomUUID() }, body: form };
  assert.equal((await request(path, send)).json.attachments.length, 2);
  assert.equal((await request(path, send)).json.attachments.length, 2);
  app.db.exec(`CREATE TRIGGER stop_delete BEFORE UPDATE ON proposals BEGIN SELECT RAISE(FAIL,'private fixture'); END`);
  const failed = await request(download, { token, method: 'DELETE' });
  assert.equal(failed.status, 500);
  assert.ok(failed.json.incident);
  assert.equal(JSON.stringify(failed.json).includes('private fixture'), false);
  assert.equal(await (await request(download, { token })).response.text(), pdf);
  app.db.exec('DROP TRIGGER stop_delete');
  assert.equal((await request(download, { token, method: 'DELETE' })).status, 200);
  assert.equal((await request(download, { token })).status, 404);
  assert.equal(app.db.prepare('SELECT count(*) AS total FROM attachment_contents').get().total, 1);
});

test('Зашифрованный снимок работающей базы и изолированное восстановление', async (t) => {
  const { request, login, dir, restart } = await fixture(t);
  const token = await login('student');
  await login('admin');
  const proposal = (await request('/proposals', { token, method: 'POST', body: sample })).json;
  const form = new FormData();
  const pdf = '%PDF-1.4\nisolated-test\n%%EOF\n';
  form.set('file', new Blob([pdf]), 'restore.pdf');
  await request(`/proposals/${proposal.id}/attachments`, { token, method: 'POST', body: form });
  const keyPath = join(dir, 'test.key');
  writeFileSync(keyPath, randomBytes(32), { mode: 0o600 });
  const file = await createBackup({ dataDir: dir, destination: join(dir, 'backups'), keyPath });
  await assert.rejects(createBackup({ dataDir: dir, destination: dir, keyPath }), /Ключ должен храниться отдельно/);
  const encrypted = readFileSync(file);
  assert.equal(encrypted.includes(Buffer.from(pdf)), false);
  const expired = join(dir, 'backups', 'practice-2020-01-01T00-00-00-000Z-0011223344556677.spbieiu-backup');
  writeFileSync(expired, encrypted);
  utimesSync(expired, new Date(0), new Date(0));
  await createBackup({ dataDir: dir, destination: join(dir, 'backups'), keyPath });
  assert.throws(() => readFileSync(expired), { code: 'ENOENT' });
  const target = join(dir, 'restored');
  const started = performance.now();
  await restoreBackup({ input: file, destination: target, keyPath });
  const copied = performance.now() - started;
  const restored = openDatabase(target, { demo: false });
  try {
    assert.equal(restored.prepare('SELECT fields FROM proposals WHERE id=?').get(proposal.id).fields, JSON.stringify(sample));
    assert.equal(Buffer.from(restored.prepare('SELECT content FROM attachment_contents').get().content).toString(), pdf);
    assert.equal(restored.prepare('SELECT count(*) AS total FROM sessions').get().total, 0);
    assert.equal(restored.prepare('SELECT count(*) AS total FROM administrator_sessions').get().total, 0);
  } finally { restored.close(); }
  await restart({ dataDir: target });
  assert.equal((await request('/session', { token })).status, 401);
  const restoredToken = await login('student');
  const download = `/proposals/${proposal.id}/attachments/1`;
  assert.equal(await (await request(download, { token: restoredToken })).response.text(), pdf);
  const online = performance.now() - started;
  t.diagnostic(`Копия: ${encrypted.length} байт; восстановление файла: ${copied.toFixed(1)} мс; до проверки входа и скачивания: ${online.toFixed(1)} мс`);
  encrypted[encrypted.length - 1] ^= 1;
  const altered = join(dir, 'altered.spbieiu-backup');
  const invalid = join(dir, 'invalid-restore');
  writeFileSync(altered, encrypted);
  await assert.rejects(restoreBackup({ input: altered, destination: invalid, keyPath }));
  assert.throws(() => readFileSync(join(invalid, 'practice.sqlite')), { code: 'ENOENT' });
  await assert.rejects(restoreBackup({ input: file, destination: target, keyPath }), { code: 'EEXIST' });
});

test('Доска, контрольная точка, отчёт, активность и проверка прав преподавателя', async (t) => {
  const { request, login } = await fixture(t);
  const student = await login('student');
  const teacher = await login('teacher');
  const list = (await request('/projects', { token: student })).json;
  const path = '/projects/' + list[0].id;
  const initial = (await request(path, { token: student })).json;
  assert.equal(list[0].proposalId, initial.proposalId);
  assert.equal(list[0].proposalStatus, 'accepted');
  assert.ok(list[0].decision);
  assert.equal(list[0].due, initial.due);
  assert.equal(list[0].currentStage.title, 'Анализ и прототип');
  assert.equal(list[0].nextTask.title, 'Подготовить макет карты');
  assert.equal(list[0].nextMilestone.title, 'Показ прототипа руководителю');
  assert.deepEqual(list[0].reminders, initial.reminders);
  assert.equal((await request(path + '/bootstrap')).status, 401);
  const loaded = await request(path + '/bootstrap', { token: teacher });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.json.user.role, 'teacher');
  assert.equal(loaded.json.project.id, initial.id);
  const blocked = await request(path + '/tasks', { method: 'POST', token: teacher, body: {} });
  assert.equal(blocked.status, 403);
  const stage = await request(path + '/stages', {
    method: 'POST', token: student, headers: { 'Idempotency-Key': 'cc36b69b-a81f-4be6-ae6a-56262950d0ac' },
    body: { title: 'Испытания', due: '2027-01-13' }
  });
  assert.equal(stage.status, 201);
  const retried = await request(path + '/stages', {
    method: 'POST', token: student, headers: { 'Idempotency-Key': 'cc36b69b-a81f-4be6-ae6a-56262950d0ac' },
    body: { title: 'Испытания', due: '2027-01-13' }
  });
  assert.equal(retried.status, 201);
  assert.equal(retried.json.stages.filter((item) => item.title === 'Испытания').length, 1);
  const stageId = stage.json.stages.find((item) => item.title === 'Испытания').id;
  const point = await request(path + `/stages/${stageId}/milestones`, {
    method: 'POST', token: student, body: { title: 'Передать результаты', due: '2027-01-12' }
  });
  assert.equal(point.status, 201);
  const milestoneId = point.json.milestones.find((item) => item.stageId === stageId).id;
  assert.equal((await request(path + `/milestones/${milestoneId}`, {
    method: 'PATCH', token: student, body: { done: true }
  })).json.milestones.find((item) => item.id === milestoneId).done, 1);
  const task = await request(path + '/tasks', { method: 'POST', token: student, body: { title: 'Проверить запуск', stageId } });
  assert.equal(task.status, 201);
  const taskId = task.json.tasks.find((item) => item.stageId === stageId).id;
  const finished = await request(path + `/tasks/${taskId}`, { method: 'PATCH', token: student, body: { status: 'done' } });
  assert.equal(finished.json.done, initial.done + 1);
  assert.equal(finished.json.percent, Math.round((initial.done + 1) / (initial.tasks.length + 1) * 100));
  const updatedFocus = await request(path + `/tasks/${initial.nextTask.id}`, { method: 'PATCH', token: student, body: { status: 'done' } });
  assert.equal(updatedFocus.json.nextTask.title, 'Добавить поиск по корпусам');
  assert.equal(updatedFocus.json.currentStage.title, 'Разработка карты');
  assert.ok(!updatedFocus.json.reminders.some((item) => item.kind === 'task' && item.id === initial.nextTask.id));
  const clearedPoint = await request(path + `/milestones/${initial.nextMilestone.id}`, { method: 'PATCH', token: student, body: { done: true } });
  assert.equal(clearedPoint.json.nextMilestone, null);
  const [updated] = (await request('/projects', { token: teacher })).json;
  assert.equal(updated.percent, clearedPoint.json.percent);
  assert.deepEqual(updated.nextTask, clearedPoint.json.nextTask);
  assert.deepEqual(updated.reminders, clearedPoint.json.reminders);
  const report = await request(path + `/stages/${stageId}/report`, {
    method: 'PUT', token: student,
    body: { description: 'Измерения выполнены', repository: 'https://example.com/repo', demo: 'https://example.com/demo' }
  });
  assert.equal(report.status, 200);
  assert.equal(report.json.reports.find((item) => item.stageId === stageId).demo, 'https://example.com/demo');
  const seen = (await request(path, { token: teacher })).json;
  assert.equal(seen.reports.length, 1);
  assert.ok(seen.activity.some((event) => event.message.includes('Сохранён отчёт')));
  assert.equal((await request(path + `/stages/${stageId}/report`, { method: 'PUT', token: teacher, body: {} })).status, 403);
});
