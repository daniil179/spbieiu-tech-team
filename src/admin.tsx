import { useState, type FormEvent } from 'react';
import { api } from './api';
import type { Role } from './model';
import { Alert, LoadState, message, PageTitle, useLoad } from './ui';
import { Icon } from './icons';

type ManagedUser = {
  id: number; email: string; role: Role; fullName: string; faculty: string; course: string;
  teacherId: number | null; teacherName: string | null;
};
const labels = { student: 'Студент', teacher: 'Преподаватель' };

function randomPassword() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), byte => alphabet[byte & 63]).join('');
}

function PasswordInput({ password, setPassword }: { password: string; setPassword: (value: string) => void }) {
  const [visible, setVisible] = useState(false);
  return <>
    <div className="password-field">
      <label>Пароль<input value={password} onChange={event => setPassword(event.target.value)} type={visible ? 'text' : 'password'}
        required minLength={12} maxLength={200} autoComplete="new-password"/></label>
      <button className="password-toggle" type="button" aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
        onClick={() => setVisible(!visible)}><Icon name={visible ? 'eye-off' : 'eye'}/></button>
    </div>
    <button className="admin-generate" type="button" onClick={() => { setPassword(randomPassword()); setVisible(true); }}>Сгенерировать пароль</button>
    <small>От 12 символов. Скопируй пароль перед сохранением.</small>
  </>;
}

function CreateAccount({ teachers, onCreated }: { teachers: ManagedUser[]; onCreated: (user: ManagedUser) => void }) {
  const [role, setRole] = useState<Role>('teacher');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError('');
    try {
      const user = await api<ManagedUser>('/admin/users', 'POST', { ...data, role, password });
      form.reset();
      setPassword('');
      onCreated(user);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <form className="panel admin-form" onSubmit={submit}>
    <h2>Добавить пользователя</h2>
    <Alert text={error}/>
    <label>Роль<select value={role} onChange={event => setRole(event.target.value as Role)}>
      <option value="teacher">Преподаватель</option><option value="student">Студент</option>
    </select></label>
    <label>ФИО<input name="fullName" required maxLength={120} placeholder="Фамилия Имя Отчество" autoComplete="off"/></label>
    <label>Логин (e-mail)<input name="email" type="email" required maxLength={180} placeholder="name@example.com" autoComplete="off"/></label>
    <div className="form-grid">
      <label>Факультет<input name="faculty" maxLength={100} placeholder="При необходимости"/></label>
      {role === 'student' && <label>Курс<select name="course" defaultValue="">
        <option value="">Не указан</option>{[1, 2, 3, 4, 5, 6].map(course => <option key={course}>{course}</option>)}
      </select></label>}
    </div>
    {role === 'student' && <label>Преподаватель<select name="teacherId" required defaultValue="">
      <option value="">Выбери преподавателя</option>
      {teachers.map(teacher => <option key={teacher.id} value={teacher.id}>{teacher.fullName} ({teacher.email})</option>)}
    </select></label>}
    {role === 'student' && teachers.length === 0 && <Alert text="Сначала добавь преподавателя."/>}
    <PasswordInput password={password} setPassword={setPassword}/>
    <button className="primary full" disabled={busy || (role === 'student' && !teachers.length)}>{busy ? 'Создание…' : 'Создать учётную запись'}</button>
  </form>;
}

function ResetPassword({ user, close, onSaved }: { user: ManagedUser; close: () => void; onSaved: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/admin/users/${user.id}/password`, 'PUT', { password });
      onSaved();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <form className="admin-reset" onSubmit={submit}>
    <strong>Новый пароль для {user.fullName}</strong>
    <Alert text={error}/>
    <PasswordInput password={password} setPassword={setPassword}/>
    <small>После смены пароля пользователю потребуется заново войти.</small>
    <div className="form-actions"><button type="button" onClick={close}>Отмена</button>
      <button className="primary" disabled={busy}>{busy ? 'Сохранение…' : 'Сменить пароль'}</button></div>
  </form>;
}

export function AdminPage() {
  const data = useLoad<ManagedUser[]>('/admin/users');
  const [filter, setFilter] = useState<'all' | Role>('all');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [resetId, setResetId] = useState<number>();
  const users = data.value ?? [];
  const teachers = users.filter(user => user.role === 'teacher');
  const filtered = users.filter(user => (filter === 'all' || user.role === filter) &&
    (user.fullName + ' ' + user.email).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <PageTitle title="Администрирование" summary="Управляй учётными записями и назначай преподавателей студентам."/>
    <Alert text={notice} success/>
    {data.value === undefined ? <LoadState error={data.error} retry={data.retry}/> :
      <div className="admin-layout">
        <CreateAccount teachers={teachers} onCreated={user => {
          setNotice(`Учётная запись ${user.fullName} создана.`);
          data.retry();
        }}/>
        <section className="panel admin-users">
          <h2>Пользователи <span className="admin-count">{users.length}</span></h2>
          <div className="admin-filter">
            <label>Поиск<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="ФИО или e-mail"/></label>
            <label>Роль<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
              <option value="all">Все</option><option value="teacher">Преподаватели</option><option value="student">Студенты</option>
            </select></label>
          </div>
          {filtered.length === 0 && <p className="muted">Пользователи не найдены.</p>}
          <ul className="admin-user-list">
            {filtered.map(user => <li key={user.id}>
              <div className="admin-user-row"><div>
                <strong>{user.fullName}</strong><small>{user.email}</small>
                <span className="tag">{labels[user.role]}</span>
                {user.role === 'student' && <small>Преподаватель: {user.teacherName ?? 'Не назначен'}</small>}
              </div><button onClick={() => setResetId(resetId === user.id ? undefined : user.id)}>Сменить пароль</button></div>
              {resetId === user.id && <ResetPassword user={user} close={() => setResetId(undefined)}
                onSaved={() => { setResetId(undefined); setNotice(`Пароль для ${user.fullName} изменён.`); }}/>}
            </li>)}
          </ul>
        </section>
      </div>}
  </>;
}
