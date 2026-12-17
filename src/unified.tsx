import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, endpoint } from './api';
import type { AccountRole } from './model';
import { Alert, message } from './ui';

type Fields = { title: string; description: string; goals: string; requirements: string;
  tech_stack: string; deadline: string; expected_result: string; team_roles: string };
type Version = Fields & { version: number };
type TechnicalTask = { id: number; project_id: number; status: string; current_version: number;
  versions: Version[]; source_idea_id: number | null };
const prefix = '/integrations/core';
const labels: Record<keyof Fields, string> = { title: 'Название', description: 'Описание', goals: 'Цели',
  requirements: 'Требования', tech_stack: 'Стек', deadline: 'Срок', expected_result: 'Ожидаемый результат', team_roles: 'Роли в команде' };
const empty: Fields = { title: '', description: '', goals: '', requirements: '', tech_stack: '',
  deadline: '', expected_result: '', team_roles: '' };
const statuses: Record<string, string> = { draft: 'Черновик', review: 'На проверке', revision: 'Доработка',
  accepted: 'Принято', rejected: 'Отклонено' };

export function IdeasPage() {
  return <section><h1>Идеи и команды</h1><p>Преобразование своей идеи создаёт команду и черновик в разделе «ТЗ и версии».</p>
    <iframe className="community-frame" title="Лента идей, поиск команды и уведомления" src="/community/"/></section>;
}

export function UnifiedTasksPage({ role }: { role: AccountRole }) {
  const [tasks, setTasks] = useState<TechnicalTask[]>([]);
  const [selected, setSelected] = useState<number | undefined>(() => { const id = Number(new URLSearchParams(window.location.search).get('task')); return id > 0 ? id : undefined; });
  const [fields, setFields] = useState<Fields>(empty);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [comments, setComments] = useState<{ author_id: number; text: string }[]>([]);
  const [comment, setComment] = useState('');
  const [attachments, setAttachments] = useState<{id: number; filename: string; size: number}[]>([]);
  const [file, setFile] = useState<File>();
  const [workspace, setWorkspace] = useState<number>();
  const active = tasks.find(t => t.id === selected);
  async function load() {
    const result = await api<TechnicalTask[]>(prefix + '/integration/tasks');
    setTasks(result);
  }
  useEffect(() => { void load().catch(e => setError(message(e))); }, []);
  useEffect(() => {
    if (!active) return;
    setFields({ ...active.versions.at(-1)! });
    setWorkspace(undefined); setFile(undefined);
    void api<{id: number; filename: string; size: number}[]>(prefix + `/tasks/${active.id}/attachments`)
      .then(setAttachments).catch(e => setError(message(e)));
    void api<{ author_id: number; text: string }[]>(prefix + `/tasks/${active.id}/comments`)
      .then(setComments).catch(e => setError(message(e)));
  }, [selected, active?.current_version]);
  async function run(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); await load(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      if (creating) {
        const p = await api<{ id: number }>(prefix + '/projects', 'POST', { name: fields.title, description: fields.description });
        const task = await api<{ id: number }>(prefix + `/projects/${p.id}/tasks`, 'POST', fields);
        setCreating(false); setSelected(task.id);
      } else if (active) {
        await api(prefix + `/tasks/${active.id}/version`, 'PUT', fields);
        setNotice('Новая версия сохранена, предыдущие доступны в истории.');
      }
    });
  }
  return <section>
    <header className="unified-heading"><div><h1>ТЗ и версии</h1><p>Черновик → рассмотрение преподавателем → рабочая область проекта.</p></div>
      {role === 'student' && <button className="primary" disabled={busy} onClick={() => { setCreating(true); setSelected(undefined); setFields(empty); }}>Новое ТЗ</button>}</header>
    <Alert text={error}/>{notice && <p role="status">{notice}</p>}
    <div className="unified-columns"><aside className="panel">
      <button onClick={() => void run(load)} disabled={busy}>Обновить список</button>
      {!tasks.length && <p>Технических заданий пока нет.</p>}
      {tasks.map(t => <button className="unified-task" key={t.id} onClick={() => { setSelected(t.id); setCreating(false); }}>
        <strong>№{t.id} {t.versions.at(-1)?.title}</strong><span>{statuses[t.status]} · версия {t.current_version}</span>
      </button>)}
    </aside><div className="panel">
      {active && <><h2>{active.versions.at(-1)?.title}</h2><p>{statuses[active.status]} · версия {active.current_version}
        {active.source_idea_id ? ` · из идеи №${active.source_idea_id}` : ''}</p></>}
      {(creating || active) && <form onSubmit={save}>
        {(Object.keys(labels) as (keyof Fields)[]).map(name => <label key={name}>{labels[name]}
          {name === 'deadline' ? <input type="date" value={fields[name]} disabled={busy || (!creating && !(role === 'student' && ['draft','revision'].includes(active?.status || '')))}
            onChange={e => setFields({ ...fields, [name]: e.target.value })}/> :
          <textarea value={fields[name]} required={['title','description'].includes(name)}
            minLength={['title','description'].includes(name) ? 3 : undefined} maxLength={name === 'title' ? 200 : undefined}
            disabled={busy || (!creating && !(role === 'student' && ['draft','revision'].includes(active?.status || '')))}
            onChange={e => setFields({ ...fields, [name]: e.target.value })}/>}
        </label>)}
        {(creating || (role === 'student' && ['draft','revision'].includes(active?.status || ''))) &&
          <button className="primary" disabled={busy}>{creating ? 'Создать черновик' : 'Сохранить новую версию'}</button>}
      </form>}
      {active && <>
        <div className="actions">
          {role === 'student' && ['draft','revision'].includes(active.status) && <button disabled={busy}
            onClick={() => void run(async () => { await api(prefix + `/tasks/${active.id}/submit`, 'POST', {}); })}>Отправить на проверку</button>}
          {role === 'teacher' && active.status === 'review' && ['revision','accepted','rejected'].map(status => <button key={status} disabled={busy}
            onClick={() => void run(async () => { await api(prefix + `/tasks/${active.id}/status`, 'PATCH', { status }); })}>{statuses[status]}</button>)}
          {role === 'student' && active.status === 'accepted' && <button disabled={busy} onClick={() => void run(async () => {
            const result = await api<{ workspace_id: number }>(`/unified/tasks/${active.id}/publish`, 'POST', {});
            setWorkspace(result.workspace_id); setNotice('Рабочая область готова. Повторное нажатие не создаёт дубликат.');
          })}>Открыть работу над проектом</button>}
          {workspace && <Link to={`/projects/${workspace}`}>Перейти к доске проекта →</Link>}
        </div>
        <details><summary>История версий ({active.versions.length})</summary>{active.versions.map(v => <article key={v.version}>
          <h3>Версия {v.version}: {v.title}</h3><p>{v.description}</p>
          <dl>{(Object.keys(labels) as (keyof Fields)[]).filter(k => !['title','description'].includes(k)).map(k => <div key={k}><dt>{labels[k]}</dt><dd>{v[k] || '—'}</dd></div>)}</dl>
        </article>)}</details>
        <h3>Вложения</h3><p>PDF, DOCX, PNG, JPEG — до 2 МиБ на файл.</p>
        <ul>{attachments.map(a => <li key={a.id}><a href={endpoint(prefix + `/tasks/${active.id}/attachments/${a.id}`)} download>{a.filename}</a> ({a.size} байт)</li>)}</ul>
        <form onSubmit={e => { e.preventDefault(); if (!file) return; void run(async () => {
          const data = new FormData(); data.append('file', file);
          await api(prefix + `/tasks/${active.id}/attachments`, 'POST', data);
          setAttachments(await api(prefix + `/tasks/${active.id}/attachments`));
          setNotice('Вложение добавлено.');
        }); }}><label>Добавить файл<input type="file" accept=".pdf,.docx,.png,.jpg,.jpeg" onChange={e => setFile(e.target.files?.[0])}/></label>
          <button disabled={busy || !file}>Загрузить вложение</button></form>
        <h3>Комментарии</h3>{comments.map((c, i) => <p key={i}>{c.text}</p>)}
        <form onSubmit={e => { e.preventDefault(); void run(async () => {
          await api(prefix + `/tasks/${active.id}/comments`, 'POST', { text: comment }); setComment('');
          setComments(await api(prefix + `/tasks/${active.id}/comments`));
        }); }}><label>Комментарий<textarea value={comment} onChange={e => setComment(e.target.value)} required maxLength={5000}/></label>
          <button disabled={busy}>Добавить комментарий</button></form>
      </>}
      {!creating && !active && <p>Выбери ТЗ в списке или создай новое.</p>}
    </div></div>
  </section>;
}
