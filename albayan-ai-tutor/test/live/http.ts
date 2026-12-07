import { createHmac } from 'node:crypto';

export interface LiveConfig {
  backendUrl: string;
  aiUrl: string;
  aiDisabledUrl: string;
  serviceSecret: string;
  studentEmail: string;
  studentPassword: string;
  artifactDir: string;
}

export interface StudentSession {
  userId: number;
  userName: string;
  ticket: string;
}

interface LoginBody {
  user?: { id: number; name: string; role: string };
  message?: string;
}

interface TicketBody {
  token?: string;
  expires_in?: number;
  message?: string;
}

/** حافظة كوكيز بسيطة لجلسة Sanctum على Node (fetch لا يحتفظ بالكوكيز). */
export class CookieJar {
  private readonly values = new Map<string, string>();

  absorb(headers: Headers): void {
    const lines =
      typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const line of lines) {
      const pair = line.split(';', 1)[0] ?? '';
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '' || value === 'deleted') this.values.delete(name);
      else this.values.set(name, value);
    }
  }

  get(name: string): string | undefined {
    return this.values.get(name);
  }

  header(): string {
    return [...this.values.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }
}

export interface LiveResponse<T> {
  status: number;
  body: T;
}

export async function callJson<T>(
  url: string,
  init: RequestInit,
  jar?: CookieJar,
): Promise<LiveResponse<T>> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (jar !== undefined) {
    const cookie = jar.header();
    if (cookie !== '') headers.set('Cookie', cookie);
  }

  const response = await fetch(url, {
    ...init,
    headers,
    redirect: 'manual',
  });
  jar?.absorb(response.headers);

  const text = await response.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, body: body as T };
}

/**
 * تسجيل دخول حقيقي عبر Laravel Sanctum SPA:
 * CSRF cookie ← تسجيل الدخول بالجلسة ← تجديد CSRF ← تذكرة AI الموقّعة.
 */
export async function loginStudent(
  config: LiveConfig,
): Promise<StudentSession> {
  const jar = new CookieJar();

  await callJson(
    config.backendUrl + '/sanctum/csrf-cookie',
    { method: 'GET' },
    jar,
  );
  let csrf = readCsrf(jar);

  const login = await callJson<LoginBody>(
    config.backendUrl + '/api/login',
    {
      method: 'POST',
      headers: originHeaders(config.backendUrl, csrf),
      body: JSON.stringify({
        email: config.studentEmail,
        password: config.studentPassword,
      }),
    },
    jar,
  );

  if (login.status !== 200 || login.body.user === undefined) {
    throw new Error(
      `فشل تسجيل دخول الطالب: HTTP ${login.status} — ${login.body.message ?? ''}`,
    );
  }

  // الجلسة تتجدد بعد الدخول، ونطلب رمز CSRF جديدًا قبل POST التذكرة.
  await callJson(
    config.backendUrl + '/sanctum/csrf-cookie',
    { method: 'GET' },
    jar,
  );
  csrf = readCsrf(jar);

  const ticket = await callJson<TicketBody>(
    config.backendUrl + '/api/ai/session',
    {
      method: 'POST',
      headers: originHeaders(config.backendUrl, csrf),
    },
    jar,
  );

  if (ticket.status !== 200 || ticket.body.token === undefined) {
    throw new Error(
      `فشل إصدار تذكرة AI: HTTP ${ticket.status} — ${ticket.body.message ?? ''}`,
    );
  }

  return {
    userId: login.body.user.id,
    userName: login.body.user.name,
    ticket: ticket.body.token,
  };
}

function readCsrf(jar: CookieJar): string {
  const raw = jar.get('XSRF-TOKEN');
  if (raw === undefined) throw new Error('لم يصل كوكي XSRF-TOKEN من Laravel');
  return decodeURIComponent(raw);
}

function originHeaders(origin: string, csrf: string): HeadersInit {
  return {
    Origin: origin,
    Referer: origin + '/',
    'X-XSRF-TOKEN': csrf,
  };
}

export function authHeader(ticket: string): HeadersInit {
  return { Authorization: `Bearer ${ticket}` };
}

/** تذكرة HS256 موقّعة يدويًا لاختبار الرفض/الملكية دون الحاجة لمستخدم حقيقي. */
export function signTicket(
  secret: string,
  claims: Record<string, unknown>,
): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({ iat: now, exp: now + 300, ...claims });
  const data = `${header}.${payload}`;
  const signature = createHmac('sha256', secret)
    .update(data)
    .digest('base64url');
  return `${data}.${signature}`;
}

export async function createThread(
  config: LiveConfig,
  ticket: string,
  opts: { subjectId?: number; lessonId?: number } = {},
): Promise<number> {
  const response = await callJson<{ id?: string; message?: string }>(
    config.aiUrl + '/api/threads',
    {
      method: 'POST',
      headers: authHeader(ticket),
      body: JSON.stringify(opts),
    },
  );
  if (response.status >= 300 || response.body.id === undefined) {
    throw new Error(
      `فشل إنشاء المحادثة: HTTP ${response.status} — ${response.body.message ?? ''}`,
    );
  }
  return Number(response.body.id);
}

export interface ThreadDetail {
  id?: string;
  title?: string | null;
  messages?: Array<{ sender?: string; content?: string }>;
  message?: string;
}

export async function getThread(
  baseUrl: string,
  ticket: string,
  threadId: number,
): Promise<LiveResponse<ThreadDetail>> {
  return callJson<ThreadDetail>(`${baseUrl}/api/threads/${threadId}`, {
    method: 'GET',
    headers: authHeader(ticket),
  });
}

export async function ask(
  baseUrl: string,
  ticket: string,
  threadId: number,
  text: string,
): Promise<
  LiveResponse<{ reply?: string; sessionId?: string; message?: string }>
> {
  return callJson(`${baseUrl}/api/agent/threads/${threadId}/prompt`, {
    method: 'POST',
    headers: authHeader(ticket),
    body: JSON.stringify({ text }),
  });
}

export async function deleteThread(
  baseUrl: string,
  ticket: string,
  threadId: number,
): Promise<LiveResponse<{ success?: boolean; message?: string }>> {
  return callJson(`${baseUrl}/api/threads/${threadId}`, {
    method: 'DELETE',
    headers: authHeader(ticket),
  });
}

export function liveConfigFromEnv(): LiveConfig {
  const need = (key: string): string => {
    const value = process.env[key];
    if (value === undefined || value === '') {
      throw new Error(`متغير البيئة ${key} مطلوب للاختبار الحي`);
    }
    return value;
  };

  return {
    backendUrl: need('LIVE_BACKEND_URL').replace(/\/$/, ''),
    aiUrl: need('LIVE_AI_URL').replace(/\/$/, ''),
    aiDisabledUrl: need('LIVE_AI_DISABLED_URL').replace(/\/$/, ''),
    serviceSecret: need('LIVE_AI_SERVICE_SECRET'),
    studentEmail: process.env.LIVE_STUDENT_EMAIL ?? 'student@example.com',
    studentPassword: process.env.LIVE_STUDENT_PASSWORD ?? 'password',
    artifactDir: process.env.LIVE_ARTIFACT_DIR ?? '/tmp/opencode',
  };
}
