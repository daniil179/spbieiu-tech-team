import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api } from './api';
import { Icon } from './icons';
import { proposalStatuses, taskStatuses, type Project, type ProjectSummary, type Report, type Role, type Task, type TaskStatus } from './model';
import { Alert, dateLabel, Empty, External, LoadState, message, PageTitle, useLoad } from './ui';

export function ProjectsPage({ role }: { role: Role }) {
  const { value, error, retry } = useLoad<ProjectSummary[]>('/projects');
  const student = role === 'student';
  const projects = value ?? [];
  const focus = [...projects].sort((a, b) =>
    Number(b.nextTask?.status === 'doing') - Number(a.nextTask?.status === 'doing') ||
    (a.nextTask?.due ?? '9999-12-31').localeCompare(b.nextTask?.due ?? '9999-12-31'))
    .find((project) => project.nextTask);
  const checkpoint = [...projects].sort((a, b) =>
    (a.nextMilestone?.due ?? '9999-12-31').localeCompare(b.nextMilestone?.due ?? '9999-12-31'))
    .find((project) => project.nextMilestone) ?? projects.find((project) => project.reminders.length);
  const latestDecision = [...projects].sort((a, b) => b.decisionAt.localeCompare(a.decisionAt))[0];
  return <>
    <PageTitle title="Проекты" summary={student ? 'Задачи, сроки и результаты твоих проектов.' : 'Прогресс проектов, закреплённых за тобой.'}/>
    {!value ? <LoadState error={error} retry={retry}/> : value.length === 0
      ? <Empty title="Проектов пока нет" text="Проект появится после принятия технического задания."
        to="/proposals" action="К техническим заданиям"/>
      : <>
        {student && (focus?.nextTask || checkpoint) && <section className="project-focus" aria-labelledby="project-focus">
          <h2 id="project-focus">Мой фокус на сегодня</h2>
          <div className="project-focus-grid">
            {focus?.nextTask && <article className="panel next-task">
              <TaskIntro task={focus.nextTask} context={[focus.title, focus.taskStageTitle].filter(Boolean).join(' · ')}/>
              <Link className="button primary" to={`/projects/${focus.id}?task=${focus.nextTask.id}`}>
                Продолжить задачу <Icon name="right"/>
              </Link>
            </article>}
            {checkpoint && <Checkpoint project={checkpoint}/>}
          </div>
        </section>}
        <div className={student ? 'project-dashboard' : undefined}>
          <section aria-labelledby="project-list">
            <h2 id="project-list" className="project-list-heading">
              {student ? <><span className="desktop-project-label">Мои проекты</span>
                <span className="mobile-project-label">{value.length === 1 ? 'Мой проект' : 'Мои проекты'}</span></> : 'Закреплённые проекты'}
              <span className="project-count">{value.length}</span>
            </h2>
            <div className="project-list">
              {value.map((project) => <ProjectCard key={project.id} project={project}/>)}
            </div>
          </section>
          {student && latestDecision && <aside className="project-feedback" aria-labelledby="project-feedback">
            <h2 id="project-feedback">От преподавателя</h2>
            <article className="panel project-feedback-card">
              <span className={`status status-${latestDecision.proposalStatus}`}>ТЗ {proposalStatuses[latestDecision.proposalStatus].toLowerCase()}</span>
              {value.length > 1 && <h3>{latestDecision.title}</h3>}
              {latestDecision.decision && <p className="preserve">{latestDecision.decision}</p>}
              <Link className="button" to={`/proposals/${latestDecision.proposalId}`}>Посмотреть ТЗ <Icon name="right"/></Link>
            </article>
          </aside>}
        </div>
      </>}
  </>;
}

function ProjectCard({ project }: { project: ProjectSummary }) {
  return <article className="panel project-card">
    <span className="project-glyph"><Icon name="projects"/></span>
    <h3>{project.title}</h3>
    <dl className="project-dates">
      {project.currentStage && <div><dt>Текущий этап</dt><dd>{project.currentStage.title}</dd></div>}
      {project.nextDue && <div><dt>Ближайший срок</dt><dd><time dateTime={project.nextDue}>{dateLabel(project.nextDue)}</time></dd></div>}
      {project.due && <div><dt>Сдача проекта</dt><dd><time dateTime={project.due}>{dateLabel(project.due)}</time></dd></div>}
    </dl>
    <div className="project-card-progress">
      <div className="progress-caption"><span>{project.done} из {project.taskCount} задач</span><strong>{project.percent}%</strong></div>
      <progress value={project.percent} max={100} aria-label={`Выполнение проекта «${project.title}»`}/>
    </div>
    <Link className="button" to={`/projects/${project.id}`} aria-label={`Открыть проект «${project.title}»`}>
      Открыть проект <Icon name="right"/>
    </Link>
  </article>;
}

function TaskIntro({ task, context }: { task: Task; context?: string | null }) {
  return <>
    <p className="next-task-label"><Icon name="list"/>{taskStatuses[task.status]}{task.due && <> · До <time dateTime={task.due}>{dateLabel(task.due)}</time></>}</p>
    <h3>{task.title}</h3>
    {context && <p className="muted">{context}</p>}
  </>;
}

const reminderLabels = { stage: 'Этап', milestone: 'Контрольная точка', task: 'Задача' };

function Checkpoint({ project }: { project: ProjectSummary }) {
  const point = project.nextMilestone;
  const nearest = project.reminders[0];
  const item = point ?? nearest;
  const others = project.reminders.filter((reminder) =>
    point ? reminder.kind !== 'milestone' || reminder.id !== point.id : reminder !== nearest).length;
  if (!item) return null;
  return <article className="panel checkpoint">
    <p className="summary-label"><Icon name="calendar"/>{point ? 'Ближайшая контрольная точка' : 'Ближайший срок'}</p>
    <h3><time dateTime={item.due}>{dateLabel(item.due)}</time> · {item.title}</h3>
    <Link className="button" to={`/projects/${project.id}?deadlines=1`}>
      {others ? `Все сроки · ещё ${others}` : 'Открыть сроки'} <Icon name="right"/>
    </Link>
  </article>;
}

export function BoardPage({ role, initial, consume }: { role: Role; initial?: Project; consume: () => void }) {
  const { id } = useParams();
  return <BoardLoader key={id} id={id ?? ''} role={role}
    initial={initial?.id === Number(id) ? initial : undefined} consume={consume}/>;
}

function BoardLoader({ id, role, initial, consume }: { id: string; role: Role; initial?: Project; consume: () => void }) {
  const [starting] = useState(initial);
  useEffect(() => { if (starting) consume(); }, [starting, consume]);
  const { value, error, retry } = useLoad<Project>(`/projects/${id}`, starting);
  return value ? <Board initial={value} role={role}/> : <LoadState error={error} retry={retry}/>;
}

type ActiveTab = 'board' | 'stages' | 'activity';
type Apply = (route: string, method: string, body: unknown, success: string, after?: () => void) => void;

const taskColumns = Object.keys(taskStatuses) as TaskStatus[];
const mobileTaskOrder: TaskStatus[] = ['doing', 'todo', 'done'];
const mobileBoardMedia = '(max-width: 44rem)';

function subscribeToBoardWidth(update: () => void) {
  const query = window.matchMedia(mobileBoardMedia);
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}

function showMobileBoard() {
  return window.matchMedia(mobileBoardMedia).matches;
}

function reveal(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}

function Board({ initial, role }: { initial: Project; role: Role }) {
  const [project, setProject] = useState(initial);
  const [tab, setTab] = useState<ActiveTab>('board');
  const [visibleStage, setVisibleStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showTask, setShowTask] = useState(false);
  const [allDeadlines, setAllDeadlines] = useState(false);
  const [taskToReveal, setTaskToReveal] = useState<{ id: number }>();
  const location = useLocation();
  const mobile = useSyncExternalStore(subscribeToBoardWidth, showMobileBoard);
  const editable = role === 'student';
  const source = `/projects/${project.id}`;
  const boardTasks = project.tasks.filter((task) => !visibleStage || String(task.stageId) === visibleStage);
  useEffect(() => {
    let second = 0;
    const frame = requestAnimationFrame(() => { second = requestAnimationFrame(() => performance.mark('project-board-ready')); });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(second); };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const task = Number(params.get('task'));
    if (Number.isSafeInteger(task) && task > 0) reveal(`task-${task}`);
    if (params.get('deadlines') === '1') {
      setAllDeadlines(true);
      reveal('project-deadlines');
    }
  }, [location.key, location.search]);
  useEffect(() => {
    if (taskToReveal) reveal(`task-${taskToReveal.id}`);
  }, [taskToReveal]);

  const apply: Apply = (route, method, body, success, after) => {
    setBusy(true); setError(''); setNotice('');
    void api<Project>(source + route, method, body).then(
      (updated) => { setProject(updated); setNotice(success); after?.(); },
      (failure) => setError(message(failure))
    ).finally(() => setBusy(false));
  };

  function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    apply('/tasks', 'POST', { ...data, stageId: Number(data.stageId) }, 'Задача добавлена.', () => setShowTask(false));
  }

  function continueTask(task: Task) {
    setTab('board');
    setVisibleStage('');
    setTaskToReveal({ id: task.id });
  }

  const stagesDone = project.stages.filter((stage) => stage.done).length;
  const milestone = project.nextMilestone;
  const firstReminder = project.reminders[0];
  const checkpoint = milestone ?? firstReminder;
  const moreReminders = project.reminders.filter((item) =>
    milestone ? item.id !== milestone.id || item.kind !== 'milestone' : item !== firstReminder);
  const overdueMilestone = milestone && project.reminders.some((item) => item.kind === 'milestone' && item.id === milestone.id && item.overdue);
  const brief = <Link className="button" to={`/proposals/${project.proposalId}`}><Icon name="document"/>Техническое задание</Link>;

  return <>
    <Link className="back" to="/projects"><Icon name="left"/>К проектам</Link>
    <PageTitle title={project.title}>{!mobile && brief}</PageTitle>
    <section className="board-overview" aria-labelledby="board-overview">
      <h2 id="board-overview">Прогресс и следующий шаг</h2>
      <div className="board-overview-grid">
        <div className="panel progress-panel">
          <div className="summary-label">Общий прогресс</div>
          <div className="progress-caption"><strong data-testid="project-percent">{project.percent}%</strong>
            <span>{project.tasks.length ? `${project.done} из ${project.tasks.length} задач выполнено` : 'Задачи пока не добавлены'}</span></div>
          <progress value={project.percent} max={100} aria-label="Общий прогресс проекта"/>
          <p className="progress-meta"><span>Этапы: {stagesDone} / {project.stages.length}</span>
            {project.due && <span>Сдача: <time dateTime={project.due}>{dateLabel(project.due)}</time></span>}
            {mobile && project.reminders.length > 0 && <span>Напоминаний: {project.reminders.length}</span>}
          </p>
        </div>
        {((project.nextTask && !mobile) || checkpoint) && <div className="panel next-task board-next">
          {project.nextTask && !mobile && <TaskIntro task={project.nextTask} context={project.taskStageTitle}/>}
          {checkpoint && <div id="project-deadlines" className={`board-checkpoint ${(milestone ? overdueMilestone : firstReminder?.overdue) ? 'overdue' : ''}`} tabIndex={-1}>
            <p className="summary-label"><Icon name="calendar"/>{milestone ? 'Ближайшая контрольная точка' : reminderLabels[firstReminder.kind]}</p>
            <p><time dateTime={checkpoint.due}>{dateLabel(checkpoint.due)}</time> · {checkpoint.title}
              {(milestone ? overdueMilestone : firstReminder?.overdue) && <strong> · Просрочено</strong>}</p>
            {moreReminders.length > 0 && <button className="small" type="button" aria-expanded={allDeadlines}
              aria-controls="more-reminders" onClick={() => setAllDeadlines(!allDeadlines)}>
              {allDeadlines ? 'Свернуть сроки' : `Показать ещё ${moreReminders.length}`}
            </button>}
            {moreReminders.length > 0 && <ul id="more-reminders" className="board-reminders" hidden={!allDeadlines}>
              {moreReminders.map((item) => <li key={item.kind + item.id}>
                <time dateTime={item.due}>{dateLabel(item.due)}</time> · {reminderLabels[item.kind]} · {item.title}
                {item.overdue && <strong> · Просрочено</strong>}
              </li>)}
            </ul>}
          </div>}
          {project.nextTask && !mobile && <button type="button" className={editable ? 'primary' : undefined}
            onClick={() => project.nextTask && continueTask(project.nextTask)}>
            {editable ? 'Продолжить задачу' : 'Показать задачу'} <Icon name="right"/>
          </button>}
        </div>}
      </div>
    </section>
    <nav className="section-nav" aria-label="Разделы проекта">
      {([['board', 'Доска задач', 'list'], ['stages', 'Этапы и отчёты', 'layers'], ['activity', 'Активность', 'activity']] as const)
        .map(([id, label, icon]) => <button key={id} aria-pressed={tab === id}
          onClick={() => setTab(id)}><Icon name={icon}/>{label}</button>)}
    </nav>
    <Alert text={error}/><Alert text={notice} success/>
    {tab === 'board' && <>
      <div className="toolbar board-toolbar">
        <label>Этап <select value={visibleStage} onChange={(event) => setVisibleStage(event.target.value)}>
          <option value="">Все этапы</option>
          {project.stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.title}</option>)}
        </select></label>
        {editable && <button className="primary" disabled={busy} aria-expanded={project.stages.length ? showTask : undefined}
          onClick={() => project.stages.length ? setShowTask(!showTask) : setTab('stages')}>
          {!showTask && <Icon name="plus"/>}{project.stages.length ? showTask ? 'Свернуть форму' : 'Новая задача' : 'Сначала добавь этап'}</button>}
      </div>
      {editable && showTask && <form className="panel inline-form" onSubmit={addTask}>
        <label>Название задачи<input name="title" required maxLength={160}/></label>
        <label>Этап<select name="stageId" required defaultValue={visibleStage || String(project.stages[0]?.id ?? '')}>
          {project.stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.title}</option>)}
        </select></label>
        <label>Срок<input name="due" type="date"/></label>
        <button className="primary" disabled={busy}>Добавить задачу</button>
      </form>}
      <div className={mobile ? 'mobile-board' : 'kanban'} data-testid="project-board">
        {mobile ? <>
          {mobileTaskOrder.flatMap((status) => boardTasks.filter((task) => task.status === status))
            .map((task) => <TaskCard key={task.id} task={task} stageTitle={project.stages.find((stage) => stage.id === task.stageId)?.title}
              mobile editable={editable} busy={busy} apply={apply}/>)}
          <p className="mobile-task-count">{boardTasks.length
            ? `Показано задач: ${boardTasks.length} из ${project.tasks.length} · Завершено: ${boardTasks.filter((task) => task.status === 'done').length}`
            : visibleStage ? 'На этом этапе пока нет задач.' : 'Задач пока нет.'}</p>
        </> : taskColumns.map((status) => {
          const tasks = boardTasks.filter((task) => task.status === status);
          return <section className={`lane lane-${status}`} key={status} aria-label={taskStatuses[status]}>
            <header><span className="state-dot"/><h2>{taskStatuses[status]}</h2><span className="count">{tasks.length}</span></header>
            {tasks.length === 0 && <p className="lane-empty">Нет задач</p>}
            {tasks.map((task) => <TaskCard key={task.id} task={task} stageTitle={project.stages.find((stage) => stage.id === task.stageId)?.title}
              editable={editable} busy={busy} apply={apply}/>)}
          </section>;
        })}
      </div>
    </>}
    {tab === 'stages' && <Stages project={project} editable={editable} busy={busy} apply={apply}/>}
    {tab === 'activity' && <section className="panel"><h2>Лента активности</h2>
      {project.activity.length === 0 ? <p className="muted">Событий пока нет.</p> : <ol className="timeline">
        {project.activity.map((event) => <li key={event.id}><p>{event.message}</p>
          <div><strong>{event.actor}</strong><time dateTime={event.occurredAt}>{dateLabel(event.occurredAt)}</time></div></li>)}
      </ol>}
    </section>}
    {mobile && <div className="mobile-brief">{brief}</div>}
  </>;
}

function TaskCard({ task, stageTitle, mobile, editable, busy, apply }: {
  task: Task; stageTitle?: string; mobile?: boolean; editable: boolean; busy: boolean; apply: Apply;
}) {
  return <article id={`task-${task.id}`} className={`task ${mobile ? `mobile-task lane-${task.status}` : ''}`}
    tabIndex={-1} aria-labelledby={`task-title-${task.id}`}>
    {mobile && <span className="task-state"><span className="state-dot"/>{taskStatuses[task.status]}</span>}
    <small>{stageTitle}</small>
    <h3 id={`task-title-${task.id}`}>{task.title}</h3>
    <div className="task-footer">
      {task.due ? <time dateTime={task.due}>{dateLabel(task.due)}</time> : <span>Без срока</span>}
      {editable && <select aria-label={`Статус задачи «${task.title}»`} value={task.status} disabled={busy}
        onChange={(e) => apply(`/tasks/${task.id}`, 'PATCH', { status: e.target.value }, 'Статус задачи обновлён.')}>
        {taskColumns.map((key) => <option key={key} value={key}>{taskStatuses[key]}</option>)}
      </select>}
    </div>
  </article>;
}

function Stages({ project, editable, busy, apply }: { project: Project; editable: boolean; busy: boolean; apply: Apply }) {
  const [action, setAction] = useState<{ stage: number; kind: 'milestone' | 'report' }>();
  const [newStage, setNewStage] = useState(false);
  function stageSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget));
    apply('/stages', 'POST', payload, 'Этап добавлен.', () => setNewStage(false));
  }
  return <section className="stack">
    <div className="section-title"><h2>Этапы и контрольные точки</h2>
      {editable && <button className="primary" disabled={busy} onClick={() => setNewStage(!newStage)}>
        {newStage ? 'Свернуть форму' : '+ Этап'}</button>}
    </div>
    {editable && newStage && <form className="panel inline-form" onSubmit={stageSubmit}>
      <label>Название этапа<input name="title" maxLength={140} required/></label>
      <label>Срок этапа<input name="due" type="date" required/></label>
      <button className="primary" disabled={busy}>Добавить этап</button>
    </form>}
    {project.stages.length === 0 && <Empty title="Этапов пока нет" text={editable ? 'Добавь этап, чтобы планировать задачи и контрольные точки.' : 'Здесь появятся этапы, добавленные студентом.'}/>}
    {project.stages.map((stage) => {
      const currentReport = project.reports.find((report) => report.stageId === stage.id);
      const points = project.milestones.filter((point) => point.stageId === stage.id);
      return <article className="panel stage" key={stage.id}>
        <div className="section-title">
          <div><h3>{stage.title}</h3><span className="muted">Срок: {dateLabel(stage.due)}</span></div>
          {editable ? <label className="checkbox"><input type="checkbox" checked={Boolean(stage.done)} disabled={busy}
            onChange={(e) => apply(`/stages/${stage.id}`, 'PATCH', { done: e.target.checked }, 'Состояние этапа обновлено.')}/>
            Завершён</label> : <span className={`status ${stage.done ? 'status-accepted' : 'status-review'}`}>{stage.done ? 'Завершён' : 'Запланирован'}</span>}
        </div>
        <h4>Контрольные точки</h4>
        {!points.length && <p className="muted">Контрольных точек пока нет.</p>}
        {points.map((point) => <div className="milestone" key={point.id}>
          {editable ? <label className="checkbox"><input type="checkbox" checked={Boolean(point.done)} disabled={busy}
            onChange={(e) => apply(`/milestones/${point.id}`, 'PATCH', { done: e.target.checked }, 'Контрольная точка обновлена.')}/>
            {point.title}</label> : <span>{point.done ? '✓ ' : ''}{point.title}</span>}
          <span className="muted">{dateLabel(point.due)}</span>
        </div>)}
        <h4>Отчёт по этапу</h4>
        {currentReport ? <ReportPreview report={currentReport}/> : <p className="muted">Отчёт пока не добавлен.</p>}
        {editable && <div className="form-actions">
          <button type="button" disabled={busy} onClick={() => setAction((previous) =>
            previous?.stage === stage.id && previous.kind === 'milestone' ? undefined : { stage: stage.id, kind: 'milestone' })}>+ Контрольная точка</button>
          <button type="button" disabled={busy} onClick={() => setAction((previous) =>
            previous?.stage === stage.id && previous.kind === 'report' ? undefined : { stage: stage.id, kind: 'report' })}>
            {currentReport ? 'Редактировать отчёт' : '+ Отчёт'}</button>
        </div>}
        {editable && action?.stage === stage.id && (action.kind === 'milestone'
          ? <form className="inline-form inset" onSubmit={(event) => {
            event.preventDefault();
            apply(`/stages/${stage.id}/milestones`, 'POST', Object.fromEntries(new FormData(event.currentTarget)),
              'Контрольная точка добавлена.', () => setAction(undefined));
          }}>
            <label>Название контрольной точки<input name="title" maxLength={140} required/></label>
            <label>Дата контрольной точки<input name="due" type="date" required/></label>
            <button className="primary" disabled={busy}>Добавить точку</button>
          </form>
          : <form className="inset" onSubmit={(event) => {
            event.preventDefault();
            apply(`/stages/${stage.id}/report`, 'PUT', Object.fromEntries(new FormData(event.currentTarget)),
              'Отчёт сохранён.', () => setAction(undefined));
          }}>
            <label>Результат этапа<textarea name="description" rows={4} maxLength={4000} defaultValue={currentReport?.description} required/></label>
            <div className="form-grid">
              <label>Ссылка на репозиторий<input name="repository" type="url" maxLength={900} defaultValue={currentReport?.repository} required/></label>
              <label>Ссылка на демо<input name="demo" type="url" maxLength={900} defaultValue={currentReport?.demo} required/></label>
            </div>
            <button className="primary" disabled={busy}>Сохранить отчёт</button>
          </form>)}
      </article>;
    })}
  </section>;
}

function ReportPreview({ report }: { report: Report }) {
  return <div className="report"><p className="preserve">{report.description}</p>
    <div className="report-links"><External url={report.repository}>Открыть репозиторий ↗</External>
      <External url={report.demo}>Открыть демо ↗</External></div>
    <small>Обновлён {dateLabel(report.updatedAt)}</small>
  </div>;
}
