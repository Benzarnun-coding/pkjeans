import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bareName } from './addressFlag.ts';
import { markStep, markUnsure } from './page2Mark.ts';
import { sqliteD1 } from './sqliteD1.ts';

const SQL = 'CREATE TABLE meta_capi (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE audit (id INTEGER PRIMARY KEY, at TEXT, actor TEXT, action TEXT, target TEXT, detail TEXT);';
function shop(t: any, o: any) {
  const { d1, raw } = sqliteD1(SQL);
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async (u: any, init: any = {}) => {
    if (String(u).includes('orders.json')) return Response.json({ orders: [{ id: o.id, no: o.no }] });
    if (init.method === 'PUT') { puts++; const b = JSON.parse(init.body); assert.deepEqual(Object.keys(b.order), ['stage', 'customer_name']); assert.equal(b.order_items.length, o.items.length); o.customer_name = b.order.customer_name; }
    return Response.json(o);
  });
  return { env: { DB: d1, P365_COOKIE: 'c' } as any, raw, puts: () => puts };
}
const bill = (over = {}) => ({ id: 9, no: 42342, stage: 'draft', total: 249, customer_name: 'PK-2342 ประพันธ์', items: [{ id: 1, name: 'x', note: null, price: 249, quantity: 1, variant: { id: 5, code: '5011-PK-MD-30' } }], ...over });

test('the mark goes in front once and only the name changes; the name without it is the same as before', async (t) => {
  const o = bill(); const s = shop(t, o);
  assert.equal(await markUnsure(s.env, 9), true);
  assert.equal(o.customer_name, '⛔เช็กก่อน PK-2342 ประพันธ์');
  assert.equal(bareName(o.customer_name), 'ประพันธ์');
  assert.equal(await markUnsure(s.env, 9), false);
  assert.equal(s.puts(), 1);
});

test('⛔ขาดตำบล stays, a bill past draft is left alone, a bill asked for by number is marked once', async (t) => {
  for (const over of [{ customer_name: '⛔ขาดตำบล PK-2342 ก' }, { stage: 'paid' }]) { const s = shop(t, bill(over)); assert.equal(await markUnsure(s.env, 9), false); assert.equal(s.puts(), 0); t.mock.restoreAll(); }
  const o = bill(); const s = shop(t, o);
  s.raw.exec("INSERT INTO meta_capi VALUES ('p2_mark:42342', 'สี')");
  await markStep(s.env); await markStep(s.env);
  assert.equal(s.puts(), 1);
  assert.match(o.customer_name, /^⛔เช็กก่อน /);
});
