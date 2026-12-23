import type { Event } from './features.js';
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Database } from './db.js';
import { history, matches, since } from './live.js';

export function hub(db: Database) {
  const fans = new Set<(ball: Event) => void>();
  const encoded = new WeakMap<Event,string>();
  let inflight: ReturnType<typeof matches> | undefined;
  function snapshot() {
    return inflight ??= matches(db).finally(()=>{ inflight = undefined; });
  }
  let sockets: WebSocketServer | undefined;
  function attach(server: Server) {
    const ws = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
    sockets = ws;
    ws.on('connection', async (socket, req) => {
      const params = new URL(req.url!, 'http://localhost').searchParams;
      const id = params.get('matchId');
      let cursor = since(params.get('since') ?? '0');
      if (!id || cursor < 0) return socket.close(1008, 'Invalid match or sequence');
      let replaying = true;
      const pending: Event[] = [];
      function send(ball: Event) {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 4_000_000) return socket.terminate();
        if (ball.type !== 'ball') return socket.send(JSON.stringify(ball));
        if (ball.seq <= cursor) return;
        if (ball.seq !== cursor+1) return socket.terminate();
        let payload = encoded.get(ball);
        if (!payload) {
          payload = JSON.stringify({...ball,gatewayAt:Date.now()});
          encoded.set(ball,payload);
        }
        socket.send(payload);
        cursor = ball.seq;
      }
      function receive(ball: Event) {
        if (ball.matchId !== id) return;
        if (replaying) pending.push(ball);
        else send(ball);
      }
      fans.add(receive);
      socket.on('error', () => socket.terminate());
      socket.on('close', () => fans.delete(receive));
      try {
        const match = (await snapshot()).find(m => m.id === id);
        if (!match || cursor > match.seq) return socket.close(1008, 'Unknown match or future sequence');
        while (cursor < match.seq && socket.readyState === WebSocket.OPEN) {
          const batch = await history(db, id, cursor, Math.min(cursor+256, match.seq));
          if (!batch.length) return socket.close(1011, 'Missing history');
          for (const ball of batch) send(ball);
        }
        for (const ball of pending) send(ball);
        pending.length = 0;
        replaying = false;
      } catch {
        socket.close(1011, 'Replay failed');
      }
    });
  }
  return { attach, watching: () => fans.size > 0, disconnect() { sockets?.clients.forEach(socket => socket.terminate()); }, publish(ball: Event) { for (const fan of fans) fan(ball); } };
}
