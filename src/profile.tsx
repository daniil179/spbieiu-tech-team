import { useState, type FormEvent } from 'react';
import { api } from './api';
import type { User } from './model';
import { Alert, message, PageTitle } from './ui';

export function ProfilePage({ user, onSave }: { user: User; onSave: (user: User) => void }) {
  const [form, setForm] = useState({
    ...user.profile, skills: user.profile.skills.join(', '), links: user.profile.links.join('\n'),
    freeHours: user.profile.freeHours ?? 0, emailEnabled: user.profile.emailEnabled ?? false
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  function update(key: keyof typeof form, value: string | number | boolean) {
    setForm({ ...form, [key]: value });
    setSaved(false);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const updated = await api<User>('/profile', 'PUT', {
        ...form, skills: form.skills.split(',').map((skill) => skill.trim()).filter(Boolean),
        links: form.links.split('\n').map((link) => link.trim()).filter(Boolean)
      });
      onSave(updated);
      setSaved(true);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  const student = user.role === 'student';
  return <>
    <PageTitle title="Профиль" summary={user.email}/>
    <form className="panel form-panel" onSubmit={submit}>
      <h2>Основные данные</h2>
      <Alert text={error}/><Alert text={saved ? 'Профиль сохранён.' : ''} success/>
      <label>ФИО<input maxLength={120} required value={form.fullName} onChange={(e) => update('fullName', e.target.value)}/></label>
      <div className="form-grid">
        <label>Факультет<input maxLength={100} required value={form.faculty} onChange={(e) => update('faculty', e.target.value)}/></label>
        {student && <label>Курс<select required value={form.course} onChange={(e) => update('course', e.target.value)}>
          <option value="">Выбери курс</option>{[1, 2, 3, 4, 5, 6].map((course) => <option key={course}>{course}</option>)}
        </select></label>}
      </div>
      <label>Навыки<input value={form.skills} onChange={(e) => update('skills', e.target.value)} placeholder="Например, TypeScript, Figma"/>
        <small>До 12 навыков через запятую</small></label>
      <label>Свободно часов в неделю<input type="number" min="0" max="40" required value={form.freeHours}
        onChange={e => update('freeHours', Number(e.target.value))}/></label>
      <label><input type="checkbox" checked={form.emailEnabled} onChange={e => update('emailEnabled', e.target.checked)}/>
        Получать уведомления на e-mail учётной записи</label>
      <p>Курс, навыки и доступное время используются также в разделе «Идеи и команды».</p>
      {user.profile.skills.length > 0 && <div className="tags" aria-label="Сохранённые навыки">
        {user.profile.skills.map((skill) => <span className="tag" key={skill}>{skill}</span>)}</div>}
      <label>Портфолио<textarea maxLength={2000} rows={4} value={form.portfolio} onChange={(e) => update('portfolio', e.target.value)}/></label>
      <label>Ссылки<textarea rows={3} value={form.links} onChange={(e) => update('links', e.target.value)} placeholder="https://github.com/…"/>
        <small>Одна ссылка на строку, до шести ссылок</small></label>
      <div className="form-actions"><button className="primary" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить профиль'}</button></div>
    </form>
  </>;
}
