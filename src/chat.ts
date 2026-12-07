/** The chat protocol, independent of the transport. Frames are JSON: { event, data }. */
export interface Peer {
  id: string; // user id
  username: string;
  rooms: string[];
  send(event: string, data: unknown): void;
  save(): void; // persist rooms
}

const MAX_ROOMS = 10;
const now = () => new Date().toISOString();

// Content is passed through as plain text: the client renders it with React, which escapes it.
function field(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

export function handleChat(from: Peer, peers: Peer[], raw: string): void {
  const fail = (message: string, code?: string) => from.send('error', { message, code });

  let event: unknown;
  let data: Record<string, unknown>;
  try {
    ({ event, data = {} } = JSON.parse(raw));
    data = data ?? {};
  } catch {
    return fail('Invalid message');
  }

  const toRoom = (room: string, payload: object) => {
    for (const p of peers) if (p.rooms.includes(room)) p.send('message', { ...payload, timestamp: now() });
  };

  if (event === 'directMessage') {
    const target = field(data.targetUsername, 50);
    const content = field(data.message, 2000);
    if (!target || !content) return fail('Invalid message');

    const targets = peers.filter((p) => p.username === target);
    if (!targets.length) return fail(`User '${target}' is not online`, 'USER_OFFLINE');

    const timestamp = now();
    for (const p of targets) {
      p.send('directMessage', { type: 'private', sender: from.username, senderId: from.id, content, timestamp });
    }
    return from.send('directMessage', { type: 'private-sent', targetUsername: target, content, timestamp });
  }

  if (event !== 'joinRoom' && event !== 'leaveRoom' && event !== 'roomMessage') return fail('Unknown event');

  const room = field(data.room, 100);
  if (!room) return fail('Invalid room', 'INVALID_ROOM');
  const joined = from.rooms.includes(room);

  if (event === 'joinRoom') {
    if (!joined) {
      if (from.rooms.length >= MAX_ROOMS) return fail(`You can join at most ${MAX_ROOMS} rooms`);
      from.rooms.push(room);
      from.save();
    }
    return toRoom(room, { type: 'system', content: `${from.username} joined room "${room}"` });
  }

  if (!joined) return fail(`You are not in room "${room}"`);

  if (event === 'leaveRoom') {
    from.rooms.splice(from.rooms.indexOf(room), 1);
    from.save();
    toRoom(room, { type: 'system', content: `${from.username} left room "${room}"` });
    return from.send('message', { type: 'system', content: `You left room "${room}"`, timestamp: now() });
  }

  const content = field(data.message, 2000);
  if (!content) return fail('Invalid message');
  toRoom(room, { type: 'room', room, sender: from.username, senderId: from.id, content });
}
