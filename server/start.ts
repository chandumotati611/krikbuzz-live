import type { Express } from 'express';
import type { hub } from './hub.js';

export function start(app: Express, stream: ReturnType<typeof hub>, port: number, simulate = true) {
  const server = app.listen(port);
  stream.attach(server);
  if (!simulate) return server;
  app.locals.commentaryWorker?.start?.();
  const timer = setInterval(() => app.locals.step('demo').catch(console.error), 2500);
  server.on('close', () => {
    clearInterval(timer);
    app.locals.commentaryWorker?.stop?.();
  });
  return server;
}
