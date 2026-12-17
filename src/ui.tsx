import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';

export const message = (error: unknown) => error instanceof Error ? error.message : 'Произошла ошибка.';
export function dateLabel(date: string | null) {
  if (!date) return 'Без срока';
  const dateOnly = date.length === 10;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short',
    ...(dateOnly ? { timeZone: 'UTC' } : { hour: '2-digit', minute: '2-digit' })
  }).format(new Date(dateOnly ? date + 'T12:00:00Z' : date));
}

export function useLoad<T>(path: string, initial?: T) {
  const [state, setState] = useState<{ path: string; value?: T; error?: string }>({ path, value: initial });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (initial !== undefined && attempt === 0) return;
    const abort = new AbortController();
    setState({ path });
    api<T>(path, 'GET', undefined, abort.signal).then(
      (value) => { if (!abort.signal.aborted) setState({ path, value }); },
      (error) => { if (!abort.signal.aborted) setState({ path, error: message(error) }); }
    );
    return () => abort.abort();
  }, [path, attempt, initial]);
  return {
    ...(state.path === path ? state : { path }),
    retry: () => retry((previous) => previous + 1)
  };
}

export function PageTitle({ title, summary, children }: { title: string; summary?: string; children?: ReactNode }) {
  return <header className="page-title"><div><h1>{title}</h1>{summary && <p>{summary}</p>}</div>{children}</header>;
}

export function Alert({ text, success = false }: { text?: string; success?: boolean }) {
  if (!text) return null;
  return <p className={success ? 'feedback success' : 'feedback error'} role={success ? 'status' : 'alert'}>{text}</p>;
}

export function LoadState({ error, retry }: { error?: string; retry: () => void }) {
  return error
    ? <div className="panel"><Alert text={error}/><button onClick={retry}>Повторить запрос</button></div>
    : <div className="panel loading" role="status">Загрузка данных…</div>;
}

export function Empty({ title, text, to, action }: { title: string; text: string; to?: string; action?: string }) {
  return <div className="panel empty"><h2>{title}</h2><p>{text}</p>
    {to && action && <Link className="button primary" to={to}>{action}</Link>}</div>;
}

export function External({ url, children }: { url: string; children: ReactNode }) {
  try {
    const destination = new URL(url);
    if (['http:', 'https:'].includes(destination.protocol)) {
      return <a href={destination.href} target="_blank" rel="noopener noreferrer">{children}</a>;
    }
  } catch { /* Показываем невалидную ссылку текстом. */ }
  return <span>{children}</span>;
}
