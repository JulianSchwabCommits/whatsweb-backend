// End-to-end check of a running deployment: BASE_URL=https://whatsweb-6a5.pages.dev npm run test:e2e
// Creates accounts named wwtest-*@example.com; delete them afterwards (they cascade to whatsweb_users).
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const base = process.env.BASE_URL ?? 'http://localhost:8788';
const run = Date.now().toString(36);
const password = 'Test-passw0rd!';
const account = (name) => ({
  email: `wwtest-${name}-${run}@example.com`,
  username: `wwtest_${name}_${run}`,
  fullName: `Test ${name}`,
  password,
});

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed++;
  console.log('ok -', name);
};

const api = async (path, { body, token, cookie, method = body ? 'POST' : 'GET' } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(cookie && { Cookie: cookie }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, cookie: res.headers.get('set-cookie') };
};

function connect(token, origin = new URL(base).origin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/ws`, ['whatsweb', token], { origin });
    const queue = [];
    let wake = () => {};
    ws.on('message', (raw) => {
      queue.push(String(raw) === 'pong' ? { event: 'pong' } : JSON.parse(raw));
      wake();
    });
    ws.next = async () => {
      const timeout = setTimeout(() => wake(new Error('timed out waiting for a frame')), 8000);
      while (!queue.length) {
        await new Promise((res, rej) => (wake = (e) => (e ? rej(e) : res())));
      }
      clearTimeout(timeout);
      return queue.shift();
    };
    ws.emitEvent = (event, data) => ws.send(JSON.stringify({ event, data }));
    ws.idle = async () => {
      await new Promise((r) => setTimeout(r, 700));
      return queue.length === 0;
    };
    ws.on('open', () => resolve(ws));
    ws.on('unexpected-response', (_req, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
    ws.on('error', reject);
  });
}

const alice = account('alice');
const bob = account('bob');
let a, b, aCookie;

await check('health', async () => assert.equal((await api('/')).json, 'Its Running'));

await check('register two users', async () => {
  for (const [user, assign] of [[alice, (r) => ((a = r.json), (aCookie = r.cookie))], [bob, (r) => (b = r.json)]]) {
    const res = await api('/auth/register', { body: user });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.user.username, user.username);
    assign(res);
  }
  assert.match(aCookie, /HttpOnly; Secure; SameSite=Lax/);
});

await check('duplicate username, duplicate email and weak password are refused', async () => {
  const dupName = await api('/auth/register', { body: { ...account('x'), username: alice.username } });
  assert.equal(dupName.status, 409);
  const dupMail = await api('/auth/register', { body: { ...account('y'), email: alice.email } });
  assert.equal(dupMail.status, 400, JSON.stringify(dupMail.json));
  assert.equal((await api('/auth/register', { body: { ...account('z'), password: 'weakpass' } })).status, 400);
});

await check('login, and a wrong password is refused', async () => {
  const ok = await api('/auth/login', { body: { email: alice.email, password } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.user.fullName, alice.fullName);
  assert.equal((await api('/auth/login', { body: { email: alice.email, password: 'Wrong-pass1' } })).status, 401);
});

await check('me, refresh, logout', async () => {
  assert.equal((await api('/auth/me', { token: a.accessToken })).json.email, alice.email);
  assert.equal((await api('/auth/me', { token: 'junk' })).status, 401);
  const refreshed = await api('/auth/refresh', { method: 'POST', cookie: aCookie.split(';')[0] });
  assert.equal(refreshed.status, 200);
  assert.equal((await api('/auth/me', { token: refreshed.json.accessToken })).status, 200);
  assert.equal((await api('/auth/refresh', { method: 'POST' })).status, 401);
  assert.match((await api('/auth/logout', { method: 'POST' })).cookie, /Max-Age=0/);
});

await check('websocket refuses a bad token and a foreign origin', async () => {
  await assert.rejects(connect('junk'), { status: 401 });
  await assert.rejects(connect(a.accessToken, 'https://evil.example'), { status: 403 });
});

const wa = await connect(a.accessToken);
const wb = await connect(b.accessToken);

await check('websocket authenticates and answers pings', async () => {
  assert.equal((await wa.next()).event, 'authenticated');
  assert.equal((await wb.next()).event, 'authenticated');
  wa.send('ping');
  assert.equal((await wa.next()).event, 'pong');
});

const room = `room-${run}`;
await check('room chat', async () => {
  wa.emitEvent('joinRoom', { room });
  assert.match((await wa.next()).data.content, /joined room/);
  wb.emitEvent('roomMessage', { room, message: 'too early' });
  assert.equal((await wb.next()).event, 'error');
  wb.emitEvent('joinRoom', { room });
  await wa.next();
  await wb.next();
  wa.emitEvent('roomMessage', { room, message: `it's <live>` });
  for (const ws of [wa, wb]) {
    const { data } = await ws.next();
    assert.deepEqual([data.type, data.sender, data.content], ['room', alice.username, `it's <live>`]);
  }
  wb.emitEvent('leaveRoom', { room });
  assert.match((await wa.next()).data.content, /left room/);
  assert.match((await wb.next()).data.content, /You left/);
  wa.emitEvent('roomMessage', { room, message: 'after leave' });
  await wa.next();
  assert.ok(await wb.idle());
});

await check('direct messages', async () => {
  wa.emitEvent('directMessage', { targetUsername: bob.username, message: 'psst' });
  const received = await wb.next();
  assert.deepEqual([received.event, received.data.sender, received.data.content], ['directMessage', alice.username, 'psst']);
  assert.equal((await wa.next()).data.type, 'private-sent');
  wb.close();
  await new Promise((r) => setTimeout(r, 1000));
  wa.emitEvent('directMessage', { targetUsername: bob.username, message: 'gone?' });
  assert.equal((await wa.next()).data.code, 'USER_OFFLINE');
});

wa.close();

await check('login is rate limited', async () => {
  let status;
  for (let i = 0; i < 30 && status !== 429; i++) {
    status = (await api('/auth/login', { body: { email: 'bad', password: 'x' } })).status;
  }
  assert.equal(status, 429);
});

console.log(`\n${passed} checks passed against ${base}`);
process.exit(0);
