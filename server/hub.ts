import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Database } from './db.js';
import { history, matches, since, type Ball } from './live.js';

export function hub(db: Database) {
  const fans = new Set<(ball: Ball) => void>();
  function attach(server: Server) {
    const ws = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
    ws.on('connection', async (socket, req) => {
      const params = new URL(req.url!, 'http://localhost').searchParams;
      const id = params.get('matchId');
      let cursor = since(params.get('since') ?? '0');
      if (!id || cursor < 0) return socket.close(1008, 'Invalid match or sequence');
      let replaying = true;
      const pending: Ball[] = [];
      function send(ball: Ball) {
        if (ball.seq <= cursor || socket.readyState !== WebSocket.OPEN) return;
        if (ball.seq !== cursor+1 || socket.bufferedAmount > 4_000_000) return socket.terminate();
        socket.send(JSON.stringify(ball));
        cursor = ball.seq;
      }
      function receive(ball: Ball) {
        if (ball.matchId !== id) return;
        if (replaying) pending.push(ball);
        else send(ball);
      }
      fans.add(receive);
      socket.on('error', () => socket.terminate());
      socket.on('close', () => fans.delete(receive));
      try {
        const match = (await matches(db)).find(m => m.id === id);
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
  return { attach, publish(ball: Ball) { for (const fan of fans) fan(ball); } };
}
