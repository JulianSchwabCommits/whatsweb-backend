import { DurableObject } from 'cloudflare:workers';
import { handleChat, type Peer } from './chat';

interface State {
  id: string;
  username: string;
  rooms: string[];
}

/**
 * One instance holds every open socket. Per-connection state lives in the socket attachment,
 * so the object can hibernate between messages. Messages are relayed, never stored.
 */
export class ChatHub extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // Only the Worker can call this, after it has verified the token and set these headers.
  async fetch(request: Request): Promise<Response> {
    const state: State = {
      id: request.headers.get('x-user-id')!,
      username: decodeURIComponent(request.headers.get('x-username')!),
      rooms: [],
    };
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(state);
    this.peer(server).send('authenticated', { message: 'Successfully authenticated', userId: state.id });
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'whatsweb' } });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string' || message.length > 16_000) return;
    const sockets = this.ctx.getWebSockets();
    const peers = sockets.map((s) => this.peer(s));
    handleChat(peers[sockets.indexOf(ws)] ?? this.peer(ws), peers, message);
  }

  webSocketClose(ws: WebSocket): void {
    try {
      ws.close(1000);
    } catch {
      // already closed
    }
  }

  private peer(ws: WebSocket): Peer {
    const state = ws.deserializeAttachment() as State;
    return {
      ...state,
      send: (event, data) => {
        try {
          ws.send(JSON.stringify({ event, data }));
        } catch {
          // socket is closing
        }
      },
      save: () => ws.serializeAttachment(state),
    };
  }
}
