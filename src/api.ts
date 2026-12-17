let base = '/api';
let ready: Promise<void> | undefined;

export class ApiError extends Error {
  constructor(public status: number, message: string, public fields?: Record<string, string>) {
    super(message);
  }
}

function settings() {
  ready ??= fetch('/config.json').then(async (response) => {
    if (!response.ok) throw new Error('Не удалось прочитать конфигурацию приложения.');
    const config: { apiBaseUrl?: unknown } = await response.json();
    if (typeof config.apiBaseUrl !== 'string' || !config.apiBaseUrl.trim()) {
      throw new Error('В конфигурации не указан адрес API.');
    }
    const url = new URL(config.apiBaseUrl, location.origin);
    if (!['http:', 'https:'].includes(url.protocol) || (location.protocol === 'https:' && url.protocol !== 'https:') ||
        url.username || url.password || url.search || url.hash) {
      throw new Error('Недопустимый адрес API.');
    }
    base = url.href.replace(/\/$/, '');
  }).catch((error) => { ready = undefined; throw error; });
  return ready;
}

export function endpoint(path: string) { return base + path; }

export async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  await settings();
  const multipart = body instanceof FormData;
  const headers = new Headers();
  if (!['GET', 'HEAD'].includes(method)) headers.set('X-Spbieiu-Request', '1');
  if (body !== undefined && !multipart) headers.set('Content-Type', 'application/json');
  const retryable = method === 'POST' && /^\/proposals$|^\/proposals\/\d+\/attachments$|^\/projects\/\d+\/(?:stages(?:\/\d+\/milestones)?|tasks)$/.test(path);
  if (retryable) headers.set('Idempotency-Key', crypto.randomUUID());
  const send = () => fetch(endpoint(path), {
    method, signal, credentials: 'include', headers,
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body)
  });
  let response: Response;
  try {
    response = await send().catch((error: unknown) => {
      if (!retryable || signal?.aborted) throw error;
      return send();
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Сервер недоступен. Проверь запуск API и повтори запрос.');
  }
  if (response.status === 401 && !(path === '/session' && method === 'POST')) {
    dispatchEvent(new Event('session-expired'));
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(response.status, data.message ?? (typeof data.detail === 'string' ? data.detail : data.error) ?? 'Не удалось выполнить запрос.', data.fields);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}
