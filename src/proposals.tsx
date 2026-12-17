import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, endpoint } from './api';
import { Icon } from './icons';
import {
  emptyProposal, proposalLabels, proposalStatuses,
  type Proposal, type ProposalDetail, type ProposalFields, type Role
} from './model';
import { Alert, dateLabel, Empty, LoadState, message, PageTitle, useLoad } from './ui';

const statuses = Object.entries(proposalStatuses);
const longFields = new Set(['description', 'goals', 'requirements', 'outcome']);
const fieldLimits: Record<keyof ProposalFields, number> = {
  title: 120, description: 4000, goals: 2000, requirements: 4000,
  stack: 500, due: 10, outcome: 2000, roles: 500
};

function Status({ item }: { item: Proposal }) {
  return <span className={`status status-${item.status}`}>{proposalStatuses[item.status]}</span>;
}

export function ProposalsPage({ role }: { role: Role }) {
  const { value, error, retry } = useLoad<Proposal[]>('/proposals');
  const [filter, setFilter] = useState('');
  const student = role === 'student';
  const visible = value?.filter((item) => !filter || item.status === filter);
  return <>
    <PageTitle title={student ? 'Мои технические задания' : 'Рассмотрение ТЗ'}
      summary={student ? 'Черновики, отправленные заявки и решения преподавателя.' : 'Технические задания, переданные тебе на рассмотрение.'}>
      {student && <Link to="/proposals/new" className="button primary"><Icon name="plus"/>Новое ТЗ</Link>}
    </PageTitle>
    {!value ? <LoadState error={error} retry={retry}/> : <>
      {value.length > 0 && <div className="toolbar">
        <label>Статус <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Все статусы</option>
          {statuses.filter(([key]) => student || key !== 'draft').map(([key, title]) =>
            <option value={key} key={key}>{title}</option>)}
        </select></label>
        <span className="muted">{visible?.length ?? 0} из {value.length}</span>
      </div>}
      {!visible?.length ? <Empty title={value.length ? 'По этому статусу ничего нет' : 'Технических заданий пока нет'}
        text={value.length ? 'Выбери другой статус.' : student ? 'Создай первое техническое задание.' : 'Отправленные задания появятся здесь.'}/>
        : <div className="records">
          {visible.map((item) => <Link className="record panel" to={`/proposals/${item.id}`} key={item.id}>
            <div><h2>{item.fields.title || 'ТЗ без названия'}</h2><p>{item.fields.description || 'Описание ещё не заполнено'}</p></div>
            <div className="record-meta"><Status item={item}/><time dateTime={item.updatedAt}>{dateLabel(item.updatedAt)}</time><Icon name="right"/></div>
          </Link>)}
        </div>}
    </>}
  </>;
}

export function ProposalPage({ role }: { role: Role }) {
  const { id } = useParams();
  if (id === 'new') {
    return role === 'student' ? <ProposalForm key="new" role={role}/>
      : <Empty title="Раздел недоступен" text="Технические задания создаются студентами." to="/proposals" action="К списку ТЗ"/>;
  }
  return <ExistingProposal key={id} id={id ?? ''} role={role}/>;
}

function ExistingProposal({ id, role }: { id: string; role: Role }) {
  const { value, error, retry } = useLoad<ProposalDetail>(`/proposals/${id}`);
  return value ? <ProposalForm role={role} initial={value}/> : <LoadState error={error} retry={retry}/>;
}

function ProposalForm({ role, initial }: { role: Role; initial?: ProposalDetail }) {
  const navigate = useNavigate();
  const [item, setItem] = useState(initial);
  const [values, setValues] = useState<ProposalFields>(initial?.fields ?? emptyProposal);
  const [decision, setDecision] = useState('accepted');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const editable = role === 'student' && (!item || ['draft', 'revision'].includes(item.status));
  const review = role === 'teacher' && item?.status === 'review';

  async function apply(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice(''); setFieldErrors({});
    try { await action(); }
    catch (failure) {
      setError(message(failure));
      if (failure instanceof ApiError && failure.fields) setFieldErrors(failure.fields);
    } finally { setBusy(false); }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const operation = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    void apply(async () => {
      let draft = item;
      if (!draft) {
        draft = await api<ProposalDetail>('/proposals', 'POST', values);
        setItem(draft);
      } else if (operation !== 'submit') {
        draft = await api<ProposalDetail>(`/proposals/${draft.id}`, 'PUT', values);
        setItem(draft);
      }
      if (operation === 'submit') {
        draft = await api<ProposalDetail>(`/proposals/${draft.id}/submit`, 'POST', values);
        setItem(draft);
      }
      if (!initial) {
        navigate(`/proposals/${draft.id}`, { replace: true });
      } else {
        setNotice(operation === 'submit' ? 'ТЗ отправлено преподавателю.' : 'Черновик сохранён.');
      }
    });
  }
  function upload(file: File | undefined) {
    if (!file || !item) return;
    if (file.size > item.limits.maxBytes) {
      setError(`Размер файла превышает ${item.limits.maxBytes / 1024 / 1024} МБ.`);
      return;
    }
    const formData = new FormData();
    formData.set('file', file);
    void apply(async () => {
      setItem(await api<ProposalDetail>(`/proposals/${item.id}/attachments`, 'POST', formData));
      setNotice('Файл прикреплён.');
    });
  }
  return <>
    <Link className="back" to="/proposals"><Icon name="left"/>К списку ТЗ</Link>
    <PageTitle title={item?.fields.title || (role === 'student' && !item ? 'Новое техническое задание' : 'Техническое задание')}>
      {item && <Status item={item}/>}
    </PageTitle>
    <Alert text={error}/><Alert text={notice} success/>
    <div className="detail-grid">
      <section className="panel form-panel">
        <h2>Содержание ТЗ</h2>
        {editable ? <form onSubmit={save}>
          {Object.entries(proposalLabels).map(([field, label]) => {
            const key = field as keyof ProposalFields;
            const onChange = (next: string) => {
              setValues({ ...values, [key]: next });
              if (fieldErrors[key]) setFieldErrors({ ...fieldErrors, [key]: '' });
            };
            const control = {
              value: values[key], required: true,
              maxLength: fieldLimits[key], disabled: busy,
              'aria-invalid': Boolean(fieldErrors[key]),
              'aria-describedby': fieldErrors[key] ? `error-${key}` : undefined
            };
            return <label key={key}>{label}
              {longFields.has(key)
                ? <textarea {...control} rows={3} onChange={(e) => onChange(e.target.value)}/>
                : <input {...control} type={key === 'due' ? 'date' : 'text'} onChange={(e) => onChange(e.target.value)}/>}
              {fieldErrors[key] && <small id={`error-${key}`} className="field-error">{fieldErrors[key]}</small>}
            </label>;
          })}
          <div className="form-actions">
            <button type="submit" value="draft" formNoValidate disabled={busy}>Сохранить черновик</button>
            <button className="primary" type="submit" value="submit" disabled={busy}>Отправить на проверку</button>
          </div>
        </form> : <dl className="description-list">
          {Object.entries(proposalLabels).map(([key, label]) => <div key={key}><dt>{label}</dt>
            <dd>{key === 'due' ? dateLabel(values.due) : values[key as keyof ProposalFields] || '—'}</dd></div>)}
        </dl>}
      </section>
      <aside className="stack">
        <section className="panel">
          <h2>Вложения</h2>
          {!item ? <p className="muted">Сохрани черновик, чтобы добавить файлы.</p> : <>
            {item.attachments.length === 0 && <p className="muted">Файлов пока нет.</p>}
            {item.attachments.map((file) => <div className="attachment" key={file.id}>
              <a href={endpoint(`/proposals/${item.id}/attachments/${file.id}`)} download={file.name}>{file.name}</a>
              <small>{Math.max(1, Math.round(file.size / 1024))} КБ</small>
              {editable && <button className="small" type="button" disabled={busy} aria-label={`Убрать ${file.name}`}
                onClick={() => void apply(async () => {
                  setItem(await api<ProposalDetail>(`/proposals/${item.id}/attachments/${file.id}`, 'DELETE'));
                  setNotice('Вложение убрано.');
                })}>Убрать</button>}
            </div>)}
            {editable && <label className="file-control">Добавить файл
              <input aria-label="Добавить файл" type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp"
                disabled={busy || item.attachments.length >= item.limits.maxFiles}
                onChange={(e) => { const selected = e.currentTarget.files?.[0]; e.currentTarget.value = ''; upload(selected); }}/>
              <small>PDF, DOCX, PNG, JPEG, WebP. До {item.limits.maxFiles} файлов по {item.limits.maxBytes / 1048576} МБ.</small>
            </label>}
          </>}
        </section>
        {review && item && <form className="panel" onSubmit={(event) => {
          event.preventDefault();
          void apply(async () => {
            setItem(await api<ProposalDetail>(`/proposals/${item.id}/decision`, 'POST', { status: decision, comment }));
            setNotice('Решение сохранено.');
          });
        }}>
          <h2>Решение преподавателя</h2>
          <label>Решение<select value={decision} onChange={(e) => setDecision(e.target.value)}>
            <option value="accepted">Принять</option><option value="revision">Вернуть на доработку</option>
            <option value="rejected">Отклонить</option>
          </select></label>
          <label>Комментарий<textarea rows={4} maxLength={2400} value={comment} onChange={(e) => setComment(e.target.value)}/></label>
          <button className="primary full" disabled={busy}>Сохранить решение</button>
        </form>}
        {item?.decision && <section className="panel"><h2>Комментарий преподавателя</h2><p className="preserve">{item.decision}</p></section>}
        {item?.projectId && <Link className="button primary" to={`/projects/${item.projectId}`}>Открыть проект<Icon name="right"/></Link>}
      </aside>
    </div>
  </>;
}
