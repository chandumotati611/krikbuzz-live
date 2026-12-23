import { once } from 'node:events';
import assert from 'node:assert/strict';

let base = process.env.BASE_URL;
let server, pg;
if (!base) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('../dist/db.js');
  const { createApp } = await import('../dist/app.js');
  const { hub } = await import('../dist/hub.js');
  const { start } = await import('../dist/start.js');
  pg = new PGlite();
  const db = drizzle(pg);
  await migrate(db);
  const stream = hub(db);
  server = start(createApp(db, 't'.repeat(32), stream.publish), stream, 0);
  await once(server,'listening');
  base = 'http://127.0.0.1:' + server.address().port;
}
const {chromium} = await import('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:375,height:750}});
  page.setDefaultTimeout(15000);
  await page.goto(base);
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  const seq = () => JSON.parse(localStorage.getItem('krikbuzz:demo:v1'))?.match.seq;
  await page.waitForFunction(seq);
  const before = await page.evaluate(seq);
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText('Scorecard',{exact:true}).click();
  await page.locator('tbody tr').first().waitFor();
  assert.equal(await page.evaluate(seq),before);
  await page.waitForTimeout(5500);
  await page.context().setOffline(false);
  await page.waitForFunction(n=>JSON.parse(localStorage.getItem('krikbuzz:demo:v1')).match.seq>=n+2,before);
  console.log('Offline scorecard and reconnect passed');
} finally {
  await browser.close();
  server?.close();
  await pg?.close();
}
