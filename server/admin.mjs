import { hashPassword, transaction } from './database.mjs';
import { requireRole } from './security.mjs';
import { HttpError, textField } from './validation.mjs';

const roles = new Set(['student', 'teacher']);

function passwordField(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 200 || !value.trim()) {
    throw new HttpError(422, 'Пароль должен содержать от 12 до 200 символов.');
  }
  return value;
}

function accountData(input) {
  const role = input?.role;
  if (!roles.has(role)) throw new HttpError(422, 'Выбери роль студента или преподавателя.');
  const email = textField(input?.email, 'E-mail', 180).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, 'Укажи корректный e-mail.');
  const fullName = textField(input?.fullName, 'ФИО', 120);
  const faculty = textField(input?.faculty, 'Факультет', 100, false);
  const course = role === 'student' ? textField(input?.course, 'Курс', 1, false) : '';
  if (course && !/^[1-6]$/.test(course)) throw new HttpError(422, 'Выбери курс от 1 до 6.');
  const teacherId = role === 'student' ? Number(input?.teacherId) : null;
  if (role === 'student' && (!Number.isSafeInteger(teacherId) || teacherId < 1)) {
    throw new HttpError(422, 'Назначь студенту преподавателя.');
  }
  return { email, role, teacherId, password: passwordField(input?.password),
    profile: { fullName, faculty, course, skills: [], portfolio: '', links: [] } };
}

function publicAccount(row) {
  const profile = JSON.parse(row.profile);
  const teacher = row.teacher_profile ? JSON.parse(row.teacher_profile) : null;
  return {
    id: row.id, email: row.email, role: row.role, fullName: profile.fullName,
    faculty: profile.faculty, course: profile.course,
    teacherId: row.teacher_id, teacherName: teacher?.fullName ?? null
  };
}

export function adminRoutes(api, db) {
  api.use('/admin', (request, _response, next) => {
    requireRole(request, 'admin');
    next();
  });
  const accountQuery = `SELECT u.id,u.email,u.role,u.profile,a.teacher_id,t.profile AS teacher_profile
    FROM users u LEFT JOIN teacher_assignments a ON a.student_id=u.id
    LEFT JOIN users t ON t.id=a.teacher_id AND t.role='teacher'`;
  const select = db.prepare(accountQuery + ' ORDER BY u.id');
  const selectOne = db.prepare(accountQuery + ' WHERE u.id=?');

  api.get('/admin/users', (_request, response) => {
    response.json(select.all().map(publicAccount));
  });

  api.post('/admin/users', (request, response) => {
    const account = accountData(request.body);
    const id = transaction(db, () => {
      if (db.prepare('SELECT id FROM users WHERE email=?').get(account.email) ||
          db.prepare('SELECT id FROM administrators WHERE email=?').get(account.email)) {
        throw new HttpError(409, 'Такой логин уже используется.');
      }
      if (account.role === 'student' &&
          !db.prepare("SELECT id FROM users WHERE id=? AND role='teacher'").get(account.teacherId)) {
        throw new HttpError(422, 'Выбранный преподаватель не найден.');
      }
      const userId = Number(db.prepare('INSERT INTO users(email,role,password,profile) VALUES (?,?,?,?)')
        .run(account.email, account.role, hashPassword(account.password), JSON.stringify(account.profile)).lastInsertRowid);
      if (account.role === 'student') {
        db.prepare('INSERT INTO teacher_assignments(student_id,teacher_id) VALUES (?,?)').run(userId, account.teacherId);
      }
      return userId;
    });
    response.status(201).json(publicAccount(selectOne.get(id)));
  });

  api.put('/admin/users/:id/password', (request, response) => {
    const password = passwordField(request.body?.password);
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, 'Пользователь не найден.');
    transaction(db, () => {
      const user = db.prepare('SELECT id FROM users WHERE id=?').get(id);
      if (!user) throw new HttpError(404, 'Пользователь не найден.');
      db.prepare('UPDATE users SET password=? WHERE id=?').run(hashPassword(password), id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    });
    response.sendStatus(204);
  });
}
