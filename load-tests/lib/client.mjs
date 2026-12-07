/*
 * عميل HTTP مشترك لحمل المنصة: جلسة Sanctum واحدة لكل حساب، ثم مسارات
 * متوازية تتقاسمها. تسجيل الدخول مقيّد بـ throttle:5,1 لكل IP، لذلك نسجّل
 * مرة واحدة لكل حساب بدل مرة لكل مسار (وإلا سقط معظم المسارات بصمت).
 */

export class CookieJar {
  constructor() {
    this.values = new Map();
  }

  absorb(setCookie) {
    for (const line of setCookie ?? []) {
      const pair = line.split(';', 1)[0] ?? '';
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '' || value === 'deleted') this.values.delete(name);
      else this.values.set(name, value);
    }
  }

  get(name) {
    return this.values.get(name);
  }

  header() {
    return [...this.values.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }
}

export async function httpJson(url, options = {}) {
  const startedAt = performance.now();
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.cookie) headers.set('Cookie', options.cookie);

  const response = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
    redirect: 'manual',
  });
  const text = await response.text();
  let body = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return {
    status: response.status,
    body,
    ms: performance.now() - startedAt,
    setCookie:
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [],
  };
}

export function csrfHeaders(csrf, origin) {
  return { Origin: origin, Referer: `${origin}/`, 'X-XSRF-TOKEN': csrf };
}

function readCsrf(jar) {
  const raw = jar.get('XSRF-TOKEN');
  if (raw === undefined) throw new Error('لم يصل كوكي XSRF-TOKEN');
  return decodeURIComponent(raw);
}

function cookieValue(cookieHeader, name) {
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  throw new Error(`الكوكي ${name} غير موجود`);
}

async function withJar(jar, url, options = {}) {
  const response = await httpJson(url, { ...options, cookie: jar.header() });
  jar.absorb(response.setCookie);
  return response;
}

/**
 * تسجيل دخول واحد: كوكي جلسة Sanctum + تذكرة AI. تُعاد الجلسة كنص كوكي
 * جاهز لتتقاسمها مسارات الحمل دون إعادة تسجيل دخول.
 */
export async function loginAccount({
  backend,
  origin,
  email,
  password,
  aiHost,
}) {
  const jar = new CookieJar();
  await withJar(jar, `${backend}/sanctum/csrf-cookie`);
  let csrf = readCsrf(jar);

  const login = await withJar(jar, `${backend}/api/login`, {
    method: 'POST',
    headers: csrfHeaders(csrf, origin),
    body: JSON.stringify({ email, password }),
  });
  if (login.status !== 200) {
    throw new Error(
      `فشل الدخول HTTP ${login.status}: ${String(login.body?.message ?? '')}`,
    );
  }

  await withJar(jar, `${backend}/sanctum/csrf-cookie`);
  csrf = readCsrf(jar);
  const ticket = await withJar(jar, `${backend}/api/ai/session`, {
    method: 'POST',
    headers: csrfHeaders(csrf, origin),
  });

  return {
    cookie: jar.header(),
    aiToken: ticket.status === 200 ? ticket.body?.token : undefined,
    aiTicketStatus: ticket.status,
  };
}

/** واجهة حساب واحدة: كل طلبات المسارات تمر من هنا فيُحسب زمنها ورمزها. */
export class Account {
  constructor({ backend, origin, aiHost, cookie, aiToken }) {
    this.backend = backend;
    this.origin = origin;
    this.aiHost = aiHost;
    this.cookie = cookie;
    this.aiToken = aiToken;
  }

  get(path) {
    return httpJson(`${this.backend}${path}`, {
      cookie: this.cookie,
      headers: this.statefulHeaders(),
    });
  }

  /** Sanctum يفعّل الجلسة فقط لطلبات تحمل Origin/Referer مطابقًا للمجال. */
  statefulHeaders() {
    return { Origin: this.origin, Referer: `${this.origin}/` };
  }

  /** الكتابة عبر جلسة Sanctum تحتاج رمز CSRF الموجود في كوكي XSRF-TOKEN. */
  writeHeaders() {
    return {
      ...this.statefulHeaders(),
      'X-XSRF-TOKEN': cookieValue(this.cookie, 'XSRF-TOKEN'),
    };
  }

  post(path, body) {
    return httpJson(`${this.backend}${path}`, {
      method: 'POST',
      headers: this.writeHeaders(),
      body: JSON.stringify(body ?? {}),
      cookie: this.cookie,
    });
  }

  put(path, body) {
    return httpJson(`${this.backend}${path}`, {
      method: 'PUT',
      headers: this.writeHeaders(),
      body: JSON.stringify(body ?? {}),
      cookie: this.cookie,
    });
  }

  aiGet(path) {
    return httpJson(`${this.aiHost}${path}`, {
      headers: { Authorization: `Bearer ${this.aiToken}` },
    });
  }

  aiPost(path, body) {
    return httpJson(`${this.aiHost}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.aiToken}` },
      body: JSON.stringify(body ?? {}),
    });
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
