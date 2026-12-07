import { describe, expect, test } from 'vitest';
import { handleChat, type Peer } from '../src/chat';

function peer(id: string, username: string) {
  const sent: { event: string; data: any }[] = [];
  const p: Peer & { sent: typeof sent } = {
    id,
    username,
    rooms: [],
    sent,
    send: (event, data) => void sent.push({ event, data }),
    save: () => {},
  };
  return p;
}

const send = (from: Peer, all: Peer[], event: string, data: unknown) =>
  handleChat(from, all, JSON.stringify({ event, data }));

describe('rooms', () => {
  test('room messages reach members only, unescaped', () => {
    const [a, b, c] = [peer('1', 'alice'), peer('2', 'bob'), peer('3', 'carol')];
    const all = [a, b, c];
    send(a, all, 'joinRoom', { room: 'dev' });
    send(b, all, 'joinRoom', { room: 'dev' });
    send(a, all, 'roomMessage', { room: 'dev', message: " it's <b> " });

    expect(b.sent.at(-1)).toMatchObject({
      event: 'message',
      data: { type: 'room', room: 'dev', sender: 'alice', senderId: '1', content: "it's <b>" },
    });
    expect(c.sent).toEqual([]);
  });

  test('cannot send to a room before joining', () => {
    const a = peer('1', 'alice');
    send(a, [a], 'roomMessage', { room: 'dev', message: 'hi' });
    expect(a.sent[0]).toMatchObject({ event: 'error' });
  });

  test('leaving stops delivery', () => {
    const [a, b] = [peer('1', 'alice'), peer('2', 'bob')];
    send(a, [a, b], 'joinRoom', { room: 'dev' });
    send(b, [a, b], 'joinRoom', { room: 'dev' });
    send(b, [a, b], 'leaveRoom', { room: 'dev' });
    const before = b.sent.length;
    send(a, [a, b], 'roomMessage', { room: 'dev', message: 'hi' });
    expect(b.sent.length).toBe(before);
    expect(b.sent.at(-1)?.data.content).toBe('You left room "dev"');
  });

  test('limits rooms per connection', () => {
    const a = peer('1', 'alice');
    for (let i = 0; i < 11; i++) send(a, [a], 'joinRoom', { room: `r${i}` });
    expect(a.rooms).toHaveLength(10);
    expect(a.sent.at(-1)).toMatchObject({ event: 'error' });
  });
});

describe('direct messages', () => {
  test('reach every socket of the target and confirm to the sender', () => {
    const [a, b1, b2] = [peer('1', 'alice'), peer('2', 'bob'), peer('2', 'bob')];
    send(a, [a, b1, b2], 'directMessage', { targetUsername: 'bob', message: 'yo' });
    for (const b of [b1, b2]) expect(b.sent[0].data).toMatchObject({ type: 'private', sender: 'alice', content: 'yo' });
    expect(a.sent[0].data).toMatchObject({ type: 'private-sent', targetUsername: 'bob' });
  });

  test('offline target', () => {
    const a = peer('1', 'alice');
    send(a, [a], 'directMessage', { targetUsername: 'ghost', message: 'yo' });
    expect(a.sent[0]).toMatchObject({ event: 'error', data: { code: 'USER_OFFLINE' } });
  });
});

test('rejects malformed and oversized input', () => {
  const a = peer('1', 'alice');
  handleChat(a, [a], 'not json');
  handleChat(a, [a], 'null');
  send(a, [a], 'joinRoom', { room: '   ' });
  send(a, [a], 'directMessage', { targetUsername: 'x', message: 'y'.repeat(2001) });
  send(a, [a], 'nope', {});
  expect(a.sent.map((m) => m.event)).toEqual(['error', 'error', 'error', 'error', 'error']);
});
