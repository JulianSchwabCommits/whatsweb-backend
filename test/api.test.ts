import { beforeEach, describe, expect, test, vi } from 'vitest';
import { handleApi, type Env } from '../src/api';

const user = { id: 'u1', email: 'a@example.com', username: 'alice', fullName: 'Alice' };
let limited = false;
const env = {
  DB_URL: 'https://db.test',
  DB_SECRET: 'db',
  JWT_SECRET: 'x'.repeat(40),
  JWT_EXPIRATION: '1h',
  AUTH_LIMIT: { limit: async () => ({ success: !limited }) },
} as unknown as Env;

const db = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ user }));
vi.stubGlobal('fetch', db);
beforeEach(() => {
  limited = false;
  db.mockClear();
});

const call = (path: string, init: RequestInit = {}) =>
  handleApi(new Request(`https://app.test/api${path}`, init), env);
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
const good = { email: 'a@example.com', password: 'Passw0rd!', username: 'alice', fullName: 'Alice' };

async function login() {
  const res = await post('/auth/login', { email: good.email, password: good.password });
  const { accessToken } = (await res.json()) as { accessToken: string };
  const cookie = res.headers.get('set-cookie')!;
  return { accessToken, cookie, refresh: cookie.split(';')[0] };
}

describe('auth', () => {
  test('register returns a token, user and a locked-down cookie', async () => {
    const res = await post('/auth/register', good);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ user });
    const cookie = res.headers.get('set-cookie')!;
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/api/auth']) expect(cookie).toContain(part);
  });

  test.each([
    [{ ...good, email: 'nope' }],
    [{ ...good, password: 'short' }],
    [{ ...good, password: 'alllowercase1' }],
    [{ ...good, username: 'ab' }],
    [{ ...good, fullName: '' }],
  ])('register rejects invalid input without touching the database', async (body) => {
    expect((await post('/auth/register', body)).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });

  test('database errors keep their status and message', async () => {
    db.mockResolvedValueOnce(Response.json({ message: 'Username already taken' }, { status: 409 }));
    const res = await post('/auth/register', good);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ message: 'Username already taken' });
  });

  test('me needs an access token; a refresh token does not count', async () => {
    const { accessToken, refresh } = await login();
    const me = (t: string) => call('/auth/me', { headers: { Authorization: `Bearer ${t}` } });
    expect((await me(accessToken)).status).toBe(200);
    expect((await me(refresh.split('=')[1])).status).toBe(401);
    expect((await call('/auth/me')).status).toBe(401);
  });

  test('refresh uses the cookie only', async () => {
    const { accessToken, refresh } = await login();
    expect((await post('/auth/refresh', undefined, { Cookie: refresh })).status).toBe(200);
    expect((await post('/auth/refresh', undefined, { Cookie: `refreshToken=${accessToken}` })).status).toBe(401);
    expect((await post('/auth/refresh')).status).toBe(401);
  });

  test('logout clears the cookie', async () => {
    const res = await post('/auth/logout');
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test('login and register are rate limited', async () => {
    limited = true;
    expect((await post('/auth/login', good)).status).toBe(429);
  });
});

describe('websocket upgrade', () => {
  const upgrade = (headers: Record<string, string>) => call('/ws', { headers: { Upgrade: 'websocket', ...headers } });

  test('rejects a foreign origin', async () => {
    expect((await upgrade({ Origin: 'https://evil.test' })).status).toBe(403);
  });

  test('rejects a missing or bad token', async () => {
    expect((await upgrade({ Origin: 'https://app.test' })).status).toBe(401);
    expect((await upgrade({ Origin: 'https://app.test', 'Sec-WebSocket-Protocol': 'whatsweb, junk' })).status).toBe(401);
  });
});
