import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, scryptSync } from 'node:crypto';

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function privateFile(path) {
  if (process.platform !== 'win32') chmodSync(path, 0o600);
}

export function openDatabase(dataDir, { demo = true } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, 'practice.sqlite');
  const db = new DatabaseSync(path);
  try {
    privateFile(path);
    db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK(role IN ('student','teacher')),
      password TEXT NOT NULL, profile TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expiration INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS administrators (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL, profile TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS administrator_sessions (
      token TEXT PRIMARY KEY, administrator_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
      expiration INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS teacher_assignments (
      student_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      CHECK(student_id<>teacher_id)
    );
    CREATE TABLE IF NOT EXISTS proposals (
      id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
      teacher_id INTEGER NOT NULL REFERENCES users(id), fields TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','review','revision','accepted','rejected')),
      decision TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY, proposal_id INTEGER NOT NULL REFERENCES proposals(id),
      name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, storage_key TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS attachment_contents (
      attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
      content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS login_attempts (
      bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS login_attempts_expires ON login_attempts(expires);
    CREATE TABLE IF NOT EXISTS request_receipts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      route TEXT NOT NULL, request_key TEXT NOT NULL, signature TEXT NOT NULL,
      expires INTEGER NOT NULL, result INTEGER,
      PRIMARY KEY (user_id, route, request_key)
    );
    CREATE INDEX IF NOT EXISTS request_receipts_expires ON request_receipts(expires);
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY, proposal_id INTEGER UNIQUE NOT NULL REFERENCES proposals(id),
      owner_id INTEGER NOT NULL REFERENCES users(id), teacher_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stages (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      title TEXT NOT NULL, due TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS milestones (
      id INTEGER PRIMARY KEY, stage_id INTEGER NOT NULL REFERENCES stages(id),
      title TEXT NOT NULL, due TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY, stage_id INTEGER NOT NULL REFERENCES stages(id),
      title TEXT NOT NULL, due TEXT, status TEXT NOT NULL CHECK(status IN ('todo','doing','done'))
    );
    CREATE TABLE IF NOT EXISTS reports (
      stage_id INTEGER PRIMARY KEY REFERENCES stages(id), description TEXT NOT NULL,
      repository TEXT NOT NULL, demo TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      actor_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL, occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS activity_project_id ON activity(project_id,id);
    CREATE INDEX IF NOT EXISTS attachment_proposal_id ON attachments(proposal_id);
    `);
    migrateAttachments(db, dataDir);
    if (demo) {
      seed(db, dataDir);
      seedAdministrator(db, dataDir);
      db.exec(`INSERT OR IGNORE INTO teacher_assignments(student_id,teacher_id)
        SELECT s.id,t.id FROM users s CROSS JOIN users t
        WHERE s.email='student@demo.local' AND s.role='student' AND t.email='teacher@demo.local' AND t.role='teacher'`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function seedAdministrator(db, dataDir) {
  const email = 'admin@demo.local';
  if (db.prepare('SELECT id FROM administrators WHERE email=?').get(email)) return;
  transaction(db, () => {
    if (db.prepare('SELECT id FROM administrators WHERE email=?').get(email)) return;
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) {
      throw new Error('Логин учебного администратора занят другой учётной записью.');
    }
    const file = join(dataDir, 'admin-account.txt');
    let password;
    if (existsSync(file)) {
      if (!lstatSync(file).isFile()) throw new Error('Файл учётной записи администратора должен быть обычным файлом.');
      const match = /^admin@demo\.local:\s*([^\s]{12,200})\s*$/.exec(readFileSync(file, 'utf8'));
      if (!match) throw new Error('Некорректный файл admin-account.txt.');
      password = match[1];
    } else {
      password = randomBytes(18).toString('base64url');
      writeFileSync(file, `${email}: ${password}\n`, { mode: 0o600, flag: 'wx' });
    }
    privateFile(file);
    db.prepare('INSERT INTO administrators(email,password,profile) VALUES (?,?,?)')
      .run(email, hashPassword(password), JSON.stringify({
        fullName: 'Администратор', faculty: '', course: '', skills: [], portfolio: '', links: []
      }));
  });
}

function migrateAttachments(db, dataDir) {
  transaction(db, () => {
    const pending = db.prepare(`SELECT id, size, storage_key FROM attachments WHERE NOT EXISTS (
      SELECT 1 FROM attachment_contents WHERE attachment_id=attachments.id)`);
    const insert = db.prepare('INSERT INTO attachment_contents(attachment_id,content) VALUES (?,?)');
    for (const file of pending.all()) {
      if (!/^[\da-f-]{36}$/.test(file.storage_key)) throw new Error('Некорректный ключ старого вложения.');
      const location = join(dataDir, 'uploads', file.storage_key);
      if (!lstatSync(location).isFile()) throw new Error('Старое вложение должно быть обычным файлом.');
      const bytes = readFileSync(location);
      if (bytes.length !== file.size) throw new Error('Размер старого вложения не совпадает с записью в базе.');
      insert.run(file.id, bytes);
    }
  });
}

export function appendActivity(db, projectId, actorId, message) {
  db.prepare('INSERT INTO activity(project_id,actor_id,message,occurred_at) VALUES (?,?,?,?)')
    .run(projectId, actorId, message, new Date().toISOString());
}

function seed(db, dataDir) {
  if (db.prepare('SELECT id FROM users LIMIT 1').get()) return;
  const demoAccounts = [
    { email: 'student@demo.local', role: 'student', fullName: 'Алексей Смирнов' },
    { email: 'teacher@demo.local', role: 'teacher', fullName: 'Елена Волкова' }
  ].map((account) => ({ ...account, password: randomBytes(12).toString('base64url') }));
  const demoText = demoAccounts.map(({ email, password }) => `${email}: ${password}`).join('\n') + '\n';
  transaction(db, () => {
    if (db.prepare('SELECT id FROM users LIMIT 1').get()) return;
    const insertUser = db.prepare('INSERT INTO users(email,role,password,profile) VALUES (?,?,?,?)');
    const [student, teacher] = demoAccounts.map(({ email, role, fullName, password }) =>
      Number(insertUser.run(email, role, hashPassword(password), JSON.stringify({
        fullName, faculty: 'Информационные технологии', course: role === 'student' ? '4' : '',
        skills: role === 'student' ? ['TypeScript', 'Figma'] : ['Наставничество'],
        portfolio: '', links: []
      })).lastInsertRowid));
    const dateAfter = (offset) => {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const fields = {
      title: 'Путеводитель по кампусу',
      description: 'Адаптивная карта для первокурсников с корпусами и службами института.',
      goals: 'Помочь студентам ориентироваться в кампусе в первые недели обучения.',
      requirements: 'Каталог корпусов, поиск по названию и информация о времени работы.',
      stack: 'React, TypeScript', due: dateAfter(14),
      outcome: 'Рабочая веб-карта с маршрутом до нужного корпуса.',
      roles: 'Разработчик интерфейса и дизайнер'
    };
    db.prepare(`INSERT INTO proposals(owner_id,teacher_id,fields,status,decision,updated_at)
      VALUES (?,?,?,'accepted',?,?)`).run(student, teacher, JSON.stringify(fields),
      'ТЗ согласовано. Можно приступать к работе.', new Date().toISOString());
    const proposalId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    const project = Number(db.prepare(`INSERT INTO projects(proposal_id,owner_id,teacher_id,title)
      VALUES (?,?,?,?)`).run(proposalId, student, teacher, fields.title).lastInsertRowid);
    const stage = db.prepare('INSERT INTO stages(project_id,title,due) VALUES (?,?,?)');
    const discovery = Number(stage.run(project, 'Анализ и прототип', dateAfter(3)).lastInsertRowid);
    const implementation = Number(stage.run(project, 'Разработка карты', dateAfter(9)).lastInsertRowid);
    db.prepare('INSERT INTO milestones(stage_id,title,due) VALUES (?,?,?)')
      .run(discovery, 'Показ прототипа руководителю', dateAfter(2));
    const task = db.prepare('INSERT INTO tasks(stage_id,title,due,status) VALUES (?,?,?,?)');
    task.run(discovery, 'Собрать список корпусов', dateAfter(1), 'done');
    task.run(discovery, 'Подготовить макет карты', dateAfter(2), 'doing');
    task.run(implementation, 'Добавить поиск по корпусам', dateAfter(6), 'todo');
    task.run(implementation, 'Проверить карту на телефоне', dateAfter(8), 'todo');
    appendActivity(db, project, teacher, 'Техническое задание принято.');
    appendActivity(db, project, student, 'Завершена задача «Собрать список корпусов».');
    writeFileSync(join(dataDir, 'demo-accounts.txt'), demoText, { mode: 0o600 });
  });
}
