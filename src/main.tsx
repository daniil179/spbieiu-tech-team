import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, ApiError } from './api';
import type { Project, User } from './model';
import { Alert, Empty, LoadState, message } from './ui';
import { BoardPage, ProjectsPage } from './projects';
import { Icon } from './icons';
import './style.css';
import { IdeasPage, UnifiedTasksPage } from './unified';

const ProfilePage = lazy(() => import('./profile').then(({ ProfilePage }) => ({ default: ProfilePage })));
const ProposalPage = lazy(() => import('./proposals').then(({ ProposalPage }) => ({ default: ProposalPage })));
const ProposalsPage = lazy(() => import('./proposals').then(({ ProposalsPage }) => ({ default: ProposalsPage })));
const AdminPage = lazy(() => import('./admin').then(({ AdminPage }) => ({ default: AdminPage })));

const roleLabel = { student: 'Студент', teacher: 'Преподаватель', admin: 'Администратор' };

function Brand() {
  return <div className="brand"><span className="brand-symbol" aria-hidden="true">Т</span><strong>СПбИЭиУ<span> Tech</span></strong></div>;
}

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const adminEntry = useLocation().pathname === '/admin';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const user = await api<User>('/session', 'POST', { email: data.get('email'), password: data.get('password') });
      if (adminEntry && user.role !== 'admin') {
        await api('/session', 'DELETE');
        setError('Для этого раздела нужна учётная запись администратора.');
      } else onLogin(user);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <main className="login">
    <section className="login-hero">
      <Brand/>
      <div className="login-copy"><h1>Студенческие<br/>проекты</h1>
        <p>Технические задания, сроки и результаты работы в одном пространстве.</p></div>
    </section>
    <section className="login-side"><form onSubmit={submit} className="login-form">
      <div className="login-heading"><h2>{adminEntry ? 'Вход администратора' : 'Вход в систему'}</h2><p>{adminEntry
        ? 'Управление учётными записями студентов и преподавателей.'
        : 'Используй учётную запись, выданную для проекта.'}</p></div>
      <Alert text={error}/>
      <label>E-mail<input name="email" type="email" maxLength={180} required autoComplete="username" autoCapitalize="none"/></label>
      <div className="password-field">
        <label>Пароль<input name="password" type={passwordVisible ? 'text' : 'password'} maxLength={200} required autoComplete="current-password"/></label>
        <button className="password-toggle" type="button" aria-label={passwordVisible ? 'Скрыть пароль' : 'Показать пароль'}
          onClick={() => setPasswordVisible(!passwordVisible)}><Icon name={passwordVisible ? 'eye-off' : 'eye'}/></button>
      </div>
      <button className="primary full login-submit" disabled={busy}>{busy ? 'Вход…' : 'Войти'}</button>
      <Link className="login-admin-link" to={adminEntry ? '/' : '/admin'}>{adminEntry ? 'Вход студента или преподавателя' : 'Вход администратора'}</Link>
    </form></section>
  </main>;
}

function App() {
  const [session, setSession] = useState<User | null>();
  const [initialError, setInitialError] = useState('');
  const [actionError, setActionError] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [startingProject, setStartingProject] = useState<Project>();
  const consumeProject = useCallback(() => setStartingProject(undefined), []);
  async function loadSession() {
    setInitialError('');
    try {
      const match = /^\/projects\/(\d+)\/?$/.exec(location.pathname);
      if (match) {
        try {
          const loaded = await api<{ user: User; project: Project }>(`/projects/${match[1]}/bootstrap`);
          setStartingProject(loaded.project);
          setSession(loaded.user);
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || ![403, 404].includes(error.status)) throw error;
        }
      }
      setSession(await api<User>('/session'));
    }
    catch (error) {
      if (error instanceof ApiError && error.status === 401) setSession(null);
      else setInitialError(message(error));
    }
  }
  useEffect(() => {
    const expired = () => { consumeProject(); setSession(null); };
    addEventListener('session-expired', expired);
    void loadSession();
    return () => removeEventListener('session-expired', expired);
  }, [consumeProject]);
  async function logout() {
    setSigningOut(true);
    setActionError('');
    try { await api('/session', 'DELETE'); consumeProject(); setSession(null); }
    catch (error) { setActionError(message(error)); }
    finally { setSigningOut(false); }
  }
  if (session === undefined) return <div className="startup"><Brand/><LoadState error={initialError} retry={loadSession}/></div>;
  if (!session) return <Login onLogin={(user) => { setSession(user); setActionError(''); }}/>;
  const initials = session.profile.fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('');
  const role = session.role;
  const admin = role === 'admin';
  return <div className="workspace">
    <a className="skip-link" href="#content">Перейти к содержимому</a>
    <aside className="sidebar">
      <Link to={admin ? '/admin' : '/projects'} aria-label="СПбИЭиУ Tech"><Brand/></Link>
      <nav aria-label="Основное меню">
        {admin ? <NavLink to="/admin"><Icon name="profile"/>Администрирование</NavLink> : <>
        <NavLink to="/projects"><Icon name="projects"/>Проекты</NavLink>
        <NavLink to="/technical-tasks"><Icon name="document"/>ТЗ и версии</NavLink>
        <NavLink to="/ideas"><Icon name="projects"/>Идеи и команды</NavLink>
        <NavLink to="/profile"><Icon name="profile"/>Профиль</NavLink>
        </>}
      </nav>
      <footer className="nav-footer"><div className="account">
        <span className="avatar">{initials}</span><div><strong>{session.profile.fullName}</strong><small>{roleLabel[session.role]}</small></div>
      </div><button className="sign-out" onClick={logout} disabled={signingOut}><Icon name="logout"/>{signingOut ? 'Выход…' : 'Выйти'}</button></footer>
    </aside>
    <main className="content" id="content" tabIndex={-1}><Alert text={actionError}/><Suspense fallback={<div className="panel loading" role="status">Загрузка раздела…</div>}>{admin ? <Routes>
      <Route path="/admin" element={<AdminPage/>}/>
      <Route path="*" element={<Navigate to="/admin" replace/>}/>
    </Routes> : <Routes>
      <Route path="/" element={<Navigate to="/projects" replace/>}/>
      <Route path="/projects" element={<ProjectsPage role={role}/>}/>
      <Route path="/projects/:id" element={<BoardPage role={role} initial={startingProject} consume={consumeProject}/>}/>
      <Route path="/technical-tasks" element={<UnifiedTasksPage role={role}/>}/>
      <Route path="/ideas" element={<IdeasPage/>}/>
      <Route path="/proposals" element={<ProposalsPage role={role}/>}/>
      <Route path="/proposals/:id" element={<ProposalPage role={role}/>}/>
      <Route path="/profile" element={<ProfilePage user={session} onSave={setSession}/>}/>
      <Route path="*" element={<Empty title="Страница не найдена" text="Проверь адрес или вернись к проектам." to="/projects" action="К проектам"/>}/>
    </Routes>}</Suspense></main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><App/></BrowserRouter>);
