import { SignJWT, jwtVerify } from 'jose';

export interface Env {
  HUB: DurableObjectNamespace;
  AUTH_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  DB_URL: string;
  DB_SECRET: string;
  JWT_SECRET: string;
  JWT_EXPIRATION: string;
}

interface User {
  id: string;
  email: string;
  username: string;
  fullName: string;
}

type TokenType = 'access' | 'refresh';

const WEEK = 7 * 24 * 60 * 60;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** All database access goes through the whatsweb-db Edge Function, which holds the service key. */
async function db(env: Env, body: object): Promise<User> {
  const res = await fetch(env.DB_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-whatsweb-secret': env.DB_SECRET },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as { user?: User; message?: string } | null;
  if (res.ok && json?.user) return json.user;
  // 403 means the shared secret is wrong: a server fault, not the caller's.
  if (res.status >= 400 && res.status < 500 && res.status !== 403 && json?.message) {
    throw new HttpError(res.status, json.message);
  }
  console.error('Database request failed', res.status, json?.message);
  throw new HttpError(502, 'Database unavailable');
}

const key = (env: Env) => new TextEncoder().encode(env.JWT_SECRET);

const sign = (env: Env, user: User, typ: TokenType) =>
  new SignJWT({ typ, email: user.email, username: user.username })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(typ === 'access' ? env.JWT_EXPIRATION : '7d')
    .sign(key(env));

async function verify(env: Env, token: string | undefined, typ: TokenType): Promise<string> {
  if (token) {
    const result = await jwtVerify(token, key(env), { algorithms: ['HS256'] }).catch(() => null);
    if (result?.payload.typ === typ && result.payload.sub) return result.payload.sub;
  }
  throw new HttpError(401, 'Invalid or expired token');
}

async function currentUser(env: Env, token: string | undefined, typ: TokenType): Promise<User> {
  const id = await verify(env, token, typ);
  return db(env, { action: 'user', id });
}

const cookie = (value: string, maxAge: number) =>
  `refreshToken=${value}; Max-Age=${maxAge}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax`;

function text(body: Record<string, unknown>, name: string, min: number, max: number): string {
  const value = body[name];
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new HttpError(400, `${name} must be ${min} to ${max} characters`);
  }
  return value;
}

async function credentials(request: Request, env: Env, action: 'login' | 'register') {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  if (!(await env.AUTH_LIMIT.limit({ key: `${action}:${ip}` })).success) {
    throw new HttpError(429, 'Too many attempts, try again in a minute');
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Invalid request body');

  const email = text(body, 'email', 3, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'email must be an email');
  if (action === 'login') return { action, email, password: text(body, 'password', 3, 100) };

  const password = text(body, 'password', 8, 100);
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[\d\W]/.test(password)) {
    throw new HttpError(400, 'Password must contain at least 1 uppercase letter, 1 lowercase letter, and 1 number or special character');
  }
  return { action, email, password, username: text(body, 'username', 3, 50), fullName: text(body, 'fullName', 3, 100) };
}

async function websocket(request: Request, env: Env): Promise<Response> {
  if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected a WebSocket');
  if (request.headers.get('Origin') !== new URL(request.url).origin) throw new HttpError(403, 'Origin not allowed');

  // Browsers cannot set headers on a WebSocket, so the token travels as the second subprotocol.
  const [protocol, token] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((s) => s.trim());
  const user = await currentUser(env, protocol === 'whatsweb' ? token : undefined, 'access');

  const headers = new Headers(request.headers);
  headers.set('x-user-id', user.id);
  headers.set('x-username', encodeURIComponent(user.username));
  return env.HUB.get(env.HUB.idFromName('global')).fetch(new Request(request.url, { headers }));
}

async function route(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/^\/api/, '') || '/';
  const bearer = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];

  switch (`${request.method} ${path}`) {
    case 'GET /':
      return new Response('Its Running');
    case 'GET /ws':
      return websocket(request, env);
    case 'POST /auth/register':
    case 'POST /auth/login': {
      const action = path.endsWith('login') ? 'login' : 'register';
      const user = await db(env, await credentials(request, env, action));
      return Response.json(
        { accessToken: await sign(env, user, 'access'), user },
        { status: action === 'register' ? 201 : 200, headers: { 'Set-Cookie': cookie(await sign(env, user, 'refresh'), WEEK) } },
      );
    }
    case 'POST /auth/refresh': {
      const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)refreshToken=([^;]+)/)?.[1];
      const user = await currentUser(env, token, 'refresh');
      return Response.json({ accessToken: await sign(env, user, 'access') });
    }
    case 'POST /auth/logout':
      return Response.json({ message: 'Logged out successfully' }, { headers: { 'Set-Cookie': cookie('', 0) } });
    case 'GET /auth/me':
      return Response.json(await currentUser(env, bearer, 'access'));
    default:
      throw new HttpError(404, 'Not found');
  }
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  try {
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be configured');
    return await route(request, env);
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ statusCode: error.status, message: error.message }, { status: error.status });
    }
    console.error(error);
    return Response.json({ statusCode: 500, message: 'Internal server error' }, { status: 500 });
  }
}
